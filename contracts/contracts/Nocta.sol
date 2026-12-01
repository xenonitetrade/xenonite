// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {LibPoseidon2Yul} from "./lib/LibPoseidon2Yul.sol";

interface IVerifier {
    function verify(bytes calldata proof, bytes32[] calldata publicInputs) external view returns (bool);
}

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IFeed {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function decimals() external view returns (uint8);
}

/// @title NOCTA: a shielded USDG pool with private-margin perps against a house book.
/// Balances are Poseidon2 notes in a depth-20 Merkle tree. Every spend is an UltraHonk proof
/// generated in the user's browser. Market, side, size and entry are public; margin, owner,
/// stops and targets are not (they are encrypted to the keeper key so it can liquidate).
contract Nocta {
    uint256 internal constant P = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001;
    uint256 internal constant DEPTH = 20;
    uint256 internal constant ROOTS = 64;
    uint256 public constant MAX_LEV = 10;
    uint256 public constant FEE_BPS = 8;
    uint256 public constant MIN_MARGIN = 10_000; // 0.01 USDG

    IERC20 public immutable usdg;
    IVerifier public immutable withdrawVerifier;
    IVerifier public immutable openVerifier;
    IVerifier public immutable closeVerifier;

    address public owner;
    uint256 public keeperX;
    uint256 public keeperY;
    uint256 public depositCap = 500e6;
    bool public paused;

    // ---- tree ----
    uint256 public nextIndex;
    uint256[DEPTH] internal zeros;
    uint256[DEPTH] internal filled;
    uint256[ROOTS] public roots;
    uint256 public rootIndex;
    mapping(uint256 => bool) public spent;

    // ---- house ----
    uint256 public house;     // USDG owned by the house book
    uint256 public reserved;  // sum of open notional: the most the house can owe
    uint256 public volume;
    uint256 public fees;

    struct Market { address feed; uint32 maxAge; bool live; string symbol; }
    Market[] public markets;

    struct Position { uint256 commit; uint64 notional; uint64 entry; uint64 openedAt; uint8 market; uint8 side; bool open; }
    Position[] public positions;

    struct OpenArgs {
        uint256 root; uint256[2] nf; uint256 changeCm; uint256 market; uint256 side; uint256 notional;
        uint256 limit; uint256 fee; uint256 inner; uint256[2] encR; uint256[5] ct;
    }

    event Leaf(uint256 indexed index, uint256 leaf, uint256 root);
    event Deposited(uint256 indexed index, uint256 amount);
    event Spent(uint256 nullifier);
    event Withdrawn(address indexed recipient, uint256 amount, uint256 relayFee);
    event Opened(uint256 indexed id, uint256 market, uint256 side, uint256 notional, uint256 entry, uint256 fee, uint256[2] encR, uint256[5] ct);
    event Closed(uint256 indexed id, uint256 mode, uint256 exit, uint256 pnlAbs, bool pnlNeg, uint256 fee, uint256 payoutIndex);
    event HouseFunded(address indexed from, uint256 amount);
    event HouseWithdrawn(address indexed to, uint256 amount);
    event MarketSet(uint256 indexed id, string symbol, address feed, uint32 maxAge, bool live);
    event KeeperKey(uint256 x, uint256 y);
    event OwnerChanged(address owner);

    error NotOwner();
    error Paused();
    error BadField();
    error UnknownRoot();
    error DoubleSpend();
    error BadProof();
    error BadArgs();
    error Price();
    error HouseShort();
    error TreeFull();

    modifier onlyOwner() { if (msg.sender != owner) revert NotOwner(); _; }
    modifier live() { if (paused) revert Paused(); _; }

    constructor(IERC20 _usdg, IVerifier _w, IVerifier _o, IVerifier _c, uint256 kx, uint256 ky) {
        usdg = _usdg; withdrawVerifier = _w; openVerifier = _o; closeVerifier = _c;
        owner = msg.sender;
        keeperX = kx; keeperY = ky;
        uint256 z = 0;
        for (uint256 i = 0; i < DEPTH; i++) { zeros[i] = z; filled[i] = z; z = LibPoseidon2Yul.hash_2(z, z); }
        roots[0] = z;
    }

    // ================= notes =================

    /// @param inner H(pk, salt) of the new note; the leaf becomes H(amount, inner).
    function deposit(uint256 inner, uint256 amount) external live {
        if (inner >= P || amount == 0 || amount > depositCap) revert BadArgs();
        _pull(amount);
        uint256 idx = _insert(LibPoseidon2Yul.hash_2(amount, inner));
        emit Deposited(idx, amount);
    }

    function withdraw(bytes calldata proof, uint256 root, uint256[2] calldata nf, address recipient, uint256 amount, uint256 relayFee, uint256 changeCm) external {
        bytes32[] memory pi = new bytes32[](7);
        pi[0] = bytes32(root); pi[1] = bytes32(nf[0]); pi[2] = bytes32(nf[1]);
        pi[3] = bytes32(uint256(uint160(recipient))); pi[4] = bytes32(amount); pi[5] = bytes32(relayFee); pi[6] = bytes32(changeCm);
        _checkRoot(root);
        _spend(nf);
        _verify(withdrawVerifier, proof, pi);
        _insert(changeCm);
        if (amount > 0) _push(recipient, amount);
        if (relayFee > 0) _push(msg.sender, relayFee);
        emit Withdrawn(recipient, amount, relayFee);
    }

    // ================= perps =================

    function open(bytes calldata proof, OpenArgs calldata a) external live {
        Market storage m = markets[a.market];
        if (!m.live || a.side > 1 || a.notional == 0 || a.notional > type(uint64).max) revert BadArgs();
        if (a.encR[0] != 0 && (a.encR[0] >= P || a.encR[1] >= P)) revert BadField();
        if (a.fee != a.notional * FEE_BPS / 10_000) revert BadArgs();
        uint256 price = _price(m);
        if (a.side == 0 ? price > a.limit : price < a.limit) revert Price();
        if (house + a.fee < reserved + a.notional) revert HouseShort();

        bytes32[] memory pi = new bytes32[](19);
        pi[0] = bytes32(a.root); pi[1] = bytes32(a.nf[0]); pi[2] = bytes32(a.nf[1]); pi[3] = bytes32(a.changeCm);
        pi[4] = bytes32(a.market); pi[5] = bytes32(a.side); pi[6] = bytes32(a.notional); pi[7] = bytes32(a.limit);
        pi[8] = bytes32(a.fee); pi[9] = bytes32(a.inner); pi[10] = bytes32(keeperX); pi[11] = bytes32(keeperY);
        pi[12] = bytes32(a.encR[0]); pi[13] = bytes32(a.encR[1]);
        for (uint256 i = 0; i < 5; i++) pi[14 + i] = bytes32(a.ct[i]);
        _checkRoot(a.root);
        _spend(a.nf);
        _verify(openVerifier, proof, pi);

        house += a.fee; fees += a.fee; reserved += a.notional; volume += a.notional;
        uint256 commit = LibPoseidon2Yul.hash_3(a.inner, LibPoseidon2Yul.hash_3(a.market, a.side, a.notional), price);
        positions.push(Position(commit, uint64(a.notional), uint64(price), uint64(block.timestamp), uint8(a.market), uint8(a.side), true));
        _insert(a.changeCm);
        emit Opened(positions.length - 1, a.market, a.side, a.notional, price, a.fee, a.encR, a.ct);
    }

    /// mode 0 owner close (exit may be any price at or below the oracle for longs, at or above for
    /// shorts), mode 1 stop/take-profit and mode 2 liquidation (exit must be the oracle price).
    function close(bytes calldata proof, uint256 id, uint256 mode, uint256 exit, uint256 payoutCm, uint256 houseAbs, bool houseNeg) external {
        Position storage p = positions[id];
        if (!p.open || mode > 2) revert BadArgs();
        uint256 price = _price(markets[p.market]);
        if (mode == 0 ? (p.side == 0 ? exit > price : exit < price) : exit != price) revert Price();
        if (exit == 0) revert Price();

        (uint256 pnlAbs, bool pnlNeg) = pnlOf(p.side, p.notional, p.entry, exit);
        uint256 fee = uint256(p.notional) * FEE_BPS / 10_000;
        if (mode < 2) {
            // house delta must be fee - pnl exactly
            (uint256 hAbs, bool hNeg) = pnlNeg ? (fee + pnlAbs, false) : (fee >= pnlAbs ? (fee - pnlAbs, false) : (pnlAbs - fee, true));
            if (hAbs != houseAbs || (hNeg && hAbs != 0) != houseNeg) revert BadArgs();
        }

        bytes32[] memory pi = new bytes32[](13);
        pi[0] = bytes32(p.commit); pi[1] = bytes32(uint256(p.market)); pi[2] = bytes32(uint256(p.side));
        pi[3] = bytes32(uint256(p.notional)); pi[4] = bytes32(uint256(p.entry)); pi[5] = bytes32(exit);
        pi[6] = bytes32(pnlAbs); pi[7] = bytes32(uint256(pnlNeg ? 1 : 0)); pi[8] = bytes32(fee); pi[9] = bytes32(mode);
        pi[10] = bytes32(payoutCm); pi[11] = bytes32(houseAbs); pi[12] = bytes32(uint256(houseNeg ? 1 : 0));
        _verify(closeVerifier, proof, pi);

        p.open = false;
        reserved -= p.notional;
        volume += p.notional;
        if (houseNeg) { if (house < houseAbs) revert HouseShort(); house -= houseAbs; }
        else house += houseAbs;
        if (mode < 2) fees += fee;
        uint256 idx = _insert(payoutCm);
        emit Closed(id, mode, exit, pnlAbs, pnlNeg, fee, idx);
    }

    function pnlOf(uint256 side, uint256 notional, uint256 entry, uint256 exit) public pure returns (uint256 abs, bool neg) {
        bool up = exit >= entry;
        abs = notional * (up ? exit - entry : entry - exit) / entry;
        if (abs > notional) abs = notional;
        neg = (side == 0) != up && abs != 0;
    }

    // ================= house =================

    function fundHouse(uint256 amount) external {
        _pull(amount);
        house += amount;
        emit HouseFunded(msg.sender, amount);
    }

    function withdrawHouse(address to, uint256 amount) external onlyOwner {
        if (house < reserved + amount) revert HouseShort();
        house -= amount;
        _push(to, amount);
        emit HouseWithdrawn(to, amount);
    }

    // ================= admin =================

    function setMarket(uint256 id, string calldata symbol, address feed, uint32 maxAge, bool isLive) external onlyOwner {
        if (id == markets.length) markets.push();
        Market storage m = markets[id];
        m.symbol = symbol; m.feed = feed; m.maxAge = maxAge; m.live = isLive;
        emit MarketSet(id, symbol, feed, maxAge, isLive);
    }
    function setKeeperKey(uint256 x, uint256 y) external onlyOwner { keeperX = x; keeperY = y; emit KeeperKey(x, y); }
    function setDepositCap(uint256 cap) external onlyOwner { depositCap = cap; }
    function setPaused(bool p) external onlyOwner { paused = p; }
    function setOwner(address o) external onlyOwner { owner = o; emit OwnerChanged(o); }

    // ================= views =================

    function currentRoot() public view returns (uint256) { return roots[rootIndex]; }
    function marketCount() external view returns (uint256) { return markets.length; }
    function positionCount() external view returns (uint256) { return positions.length; }
    function isKnownRoot(uint256 r) public view returns (bool) {
        if (r == 0) return false;
        for (uint256 i = 0; i < ROOTS; i++) if (roots[i] == r) return true;
        return false;
    }
    function marketPrice(uint256 market) external view returns (uint256) { return _price(markets[market]); }

    // ================= internals =================

    /// oracle price with 8 decimals
    function _price(Market storage m) internal view returns (uint256) {
        (, int256 ans,, uint256 at,) = IFeed(m.feed).latestRoundData();
        if (ans <= 0 || (m.maxAge != 0 && block.timestamp > at + m.maxAge)) revert Price();
        uint8 d = IFeed(m.feed).decimals();
        uint256 a = uint256(ans);
        return d == 8 ? a : d > 8 ? a / 10 ** (d - 8) : a * 10 ** (8 - d);
    }

    function _checkRoot(uint256 r) internal view { if (!isKnownRoot(r)) revert UnknownRoot(); }

    function _spend(uint256[2] calldata nf) internal {
        for (uint256 i = 0; i < 2; i++) {
            if (nf[i] >= P) revert BadField();
            if (spent[nf[i]]) revert DoubleSpend();
            spent[nf[i]] = true;
            emit Spent(nf[i]);
        }
    }

    function _verify(IVerifier v, bytes calldata proof, bytes32[] memory pi) internal view {
        for (uint256 i = 0; i < pi.length; i++) if (uint256(pi[i]) >= P) revert BadField();
        if (!v.verify(proof, pi)) revert BadProof();
    }

    function _insert(uint256 leaf) internal returns (uint256 idx) {
        if (leaf >= P) revert BadField();
        idx = nextIndex;
        if (idx >= 1 << DEPTH) revert TreeFull();
        uint256 node = leaf;
        uint256 i = idx;
        for (uint256 d = 0; d < DEPTH; d++) {
            if (i & 1 == 0) { filled[d] = node; node = LibPoseidon2Yul.hash_2(node, zeros[d]); }
            else { node = LibPoseidon2Yul.hash_2(filled[d], node); }
            i >>= 1;
        }
        rootIndex = (rootIndex + 1) % ROOTS;
        roots[rootIndex] = node;
        nextIndex = idx + 1;
        emit Leaf(idx, leaf, node);
    }

    function _pull(uint256 amount) internal { if (!usdg.transferFrom(msg.sender, address(this), amount)) revert BadArgs(); }
    function _push(address to, uint256 amount) internal { if (!usdg.transfer(to, amount)) revert BadArgs(); }
}
