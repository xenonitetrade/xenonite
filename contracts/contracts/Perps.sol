// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IVerifier, Risk} from "./lib/Common.sol";
import {Poseidon} from "./lib/Poseidon.sol";
import {Pool} from "./Pool.sol";
import {Markets} from "./Markets.sol";

interface IEdgeCard { function record(uint256 leaf) external; }

/// Isolated perps with hidden margin, plus dark RFQ: a block fill at a price the desk signed.
contract Perps is Module {
    uint256 internal constant D_CLOSED = 10;

    Pool public pool;
    Markets public markets;
    IVerifier public openVerifier;
    IVerifier public closeVerifier;
    IEdgeCard public edge;
    address public quoter;          // signs RFQ quotes
    uint256 public rfqBandBps;      // how far a quote may sit from the oracle

    struct Position { uint256 commit; uint64 notional; uint64 entry; uint64 openedAt; uint8 market; uint8 side; bool open; bool rfq; }
    Position[] public positions;
    mapping(bytes32 => bool) public quoteUsed;

    struct OpenArgs {
        uint256 root; uint256[2] nf; uint256 changeCm; uint256 market; uint256 side; uint256 notional;
        uint256 limit; uint256 fee; uint256 inner; uint256[2] encR; uint256[5] ct;
    }
    struct Quote { uint256 price; uint256 expiry; bytes sig; }

    event Opened(uint256 indexed id, uint256 market, uint256 side, uint256 notional, uint256 entry, uint256 fee, uint256[2] encR, uint256[5] ct, bool rfq);
    event Closed(uint256 indexed id, uint256 mode, uint256 exit, uint256 pnlAbs, bool pnlNeg, uint256 fee, uint256 payoutIndex);

    error Price();
    error BadQuote();

    function initialize(address owner_, Pool pool_, Markets markets_, IVerifier o, IVerifier c, IEdgeCard edge_, address quoter_) external initializer {
        __Module_init(owner_);
        pool = pool_; markets = markets_; openVerifier = o; closeVerifier = c; edge = edge_; quoter = quoter_;
        rfqBandBps = 100;
    }

    function open(bytes calldata proof, OpenArgs calldata a) external returns (uint256) {
        if (pool.paused()) revert BadArgs();
        uint256 price = markets.price(a.market);
        if (a.side == 0 ? price > a.limit : price < a.limit) revert Price();
        return _open(proof, a, price, false);
    }

    /// Dark RFQ: fill a block at a price the desk quoted off-book (within a band of the oracle).
    function openRfq(bytes calldata proof, OpenArgs calldata a, Quote calldata q) external returns (uint256) {
        if (pool.paused() || block.timestamp > q.expiry) revert BadQuote();
        bytes32 h = keccak256(abi.encode(block.chainid, address(this), a.market, a.side, a.notional, q.price, q.expiry));
        if (quoteUsed[h] || _signer(h, q.sig) != quoter) revert BadQuote();
        quoteUsed[h] = true;
        uint256 o = markets.price(a.market);
        uint256 band = o * rfqBandBps / 10_000;
        if (q.price + band < o || q.price > o + band) revert BadQuote();
        if (a.side == 0 ? q.price > a.limit : q.price < a.limit) revert Price();
        return _open(proof, a, q.price, true);
    }

    function _open(bytes calldata proof, OpenArgs calldata a, uint256 entry, bool rfq) internal returns (uint256 id) {
        if (!markets.isLive(a.market) || a.side > 1 || a.notional == 0 || a.notional > type(uint64).max) revert BadArgs();
        if (a.fee != Risk.fee(a.notional)) revert BadArgs();
        (uint256 kx, uint256 ky) = pool.keeper();
        bytes32[] memory pi = new bytes32[](19);
        pi[0] = bytes32(a.root); pi[1] = bytes32(a.nf[0]); pi[2] = bytes32(a.nf[1]); pi[3] = bytes32(a.changeCm);
        pi[4] = bytes32(a.market); pi[5] = bytes32(a.side); pi[6] = bytes32(a.notional); pi[7] = bytes32(a.limit);
        pi[8] = bytes32(a.fee); pi[9] = bytes32(a.inner); pi[10] = bytes32(kx); pi[11] = bytes32(ky);
        pi[12] = bytes32(a.encR[0]); pi[13] = bytes32(a.encR[1]);
        for (uint256 i = 0; i < 5; i++) pi[14 + i] = bytes32(a.ct[i]);
        pool.checkRoot(a.root);
        pool.spend(a.nf[0]); pool.spend(a.nf[1]);
        _verify(openVerifier, proof, pi);

        pool.houseDelta(a.fee, false);
        pool.reserve(a.notional, false);
        pool.record(a.notional, a.fee);
        uint256 commit = Poseidon.h3(a.inner, Poseidon.h3(a.market, a.side, a.notional), entry);
        positions.push(Position(commit, uint64(a.notional), uint64(entry), uint64(block.timestamp), uint8(a.market), uint8(a.side), true, rfq));
        pool.insert(a.changeCm);
        id = positions.length - 1;
        emit Opened(id, a.market, a.side, a.notional, entry, a.fee, a.encR, a.ct, rfq);
    }

    /// mode 0 owner (exit at the oracle or worse for the trader), 1 stop/take-profit, 2 liquidation
    function close(bytes calldata proof, uint256 id, uint256 mode, uint256 exit, uint256 payoutCm, uint256 houseAbs, bool houseNeg) external {
        Position storage p = positions[id];
        if (!p.open || mode > 2 || exit == 0) revert BadArgs();
        uint256 price = markets.price(p.market);
        if (mode == 0 ? (p.side == 0 ? exit > price : exit < price) : exit != price) revert Price();
        (uint256 pnlAbs, bool pnlNeg) = Risk.pnl(p.side, p.notional, p.entry, exit);
        uint256 fee = Risk.fee(p.notional);
        if (mode < 2) {
            (uint256 hAbs, bool hNeg) = Risk.add(fee, false, pnlAbs, !pnlNeg);
            if (hAbs != houseAbs || hNeg != houseNeg) revert BadArgs();
        }
        bytes32[] memory pi = new bytes32[](13);
        pi[0] = bytes32(p.commit); pi[1] = bytes32(uint256(p.market)); pi[2] = bytes32(uint256(p.side));
        pi[3] = bytes32(uint256(p.notional)); pi[4] = bytes32(uint256(p.entry)); pi[5] = bytes32(exit);
        pi[6] = bytes32(pnlAbs); pi[7] = bytes32(uint256(pnlNeg ? 1 : 0)); pi[8] = bytes32(fee); pi[9] = bytes32(mode);
        pi[10] = bytes32(payoutCm); pi[11] = bytes32(houseAbs); pi[12] = bytes32(uint256(houseNeg ? 1 : 0));
        _verify(closeVerifier, proof, pi);

        p.open = false;
        pool.reserve(p.notional, true);
        pool.houseDelta(houseAbs, houseNeg);
        pool.record(p.notional, mode < 2 ? fee : 0);
        uint256 idx = pool.insert(payoutCm);
        if (address(edge) != address(0)) edge.record(Poseidon.h3(D_CLOSED, p.commit, Poseidon.h2(pnlAbs, pnlNeg ? 1 : 0)));
        emit Closed(id, mode, exit, pnlAbs, pnlNeg, fee, idx);
    }

    function count() external view returns (uint256) { return positions.length; }

    function setQuoter(address q, uint256 bandBps) external onlyOwner { quoter = q; rfqBandBps = bandBps; }
    function setVerifiers(IVerifier o, IVerifier c) external onlyOwner { openVerifier = o; closeVerifier = c; }
    function setEdge(IEdgeCard e) external onlyOwner { edge = e; }

    function _signer(bytes32 h, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 d = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
        bytes32 r; bytes32 s; uint8 v;
        assembly { r := calldataload(sig.offset) s := calldataload(add(sig.offset, 32)) v := byte(0, calldataload(add(sig.offset, 64))) }
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return address(0);
        return ecrecover(d, v, r, s);
    }
}
