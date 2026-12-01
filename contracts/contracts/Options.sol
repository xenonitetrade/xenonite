// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IVerifier} from "./lib/Common.sol";
import {Poseidon} from "./lib/Poseidon.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Pool} from "./Pool.sol";
import {Markets} from "./Markets.sol";

/// Cash-settled European calls and puts written by the house. Terms are public, the owner is a
/// hidden tag. Payoff = notional * |S - K| / K in the money, capped at the notional; the keeper
/// settles at expiry into a note only the owner can spend.
contract Options is Module {
    uint256 internal constant YEAR = 365 days;

    Pool public pool;
    Markets public markets;
    IVerifier public buyVerifier;
    IVerifier public settleVerifier;

    struct Option { uint256 tag; uint64 notional; uint64 strike; uint64 expiry; uint8 market; uint8 kind; bool open; }
    Option[] public options;

    struct Buy { uint256 root; uint256[2] nf; uint256 changeCm; uint8 market; uint8 kind; uint64 strike; uint64 expiry; uint64 notional; uint256 premium; uint256 tag; uint256[2] encR; uint256[2] ct; }

    event Bought(uint256 indexed id, uint8 market, uint8 kind, uint256 strike, uint256 expiry, uint256 notional, uint256 premium, uint256[2] encR, uint256[2] ct);
    event Settled(uint256 indexed id, uint256 price, uint256 payout, uint256 payoutIndex);

    error NotExpired();

    function initialize(address owner_, Pool pool_, Markets markets_, IVerifier b, IVerifier s) external initializer {
        __Module_init(owner_);
        pool = pool_; markets = markets_; buyVerifier = b; settleVerifier = s;
    }

    /// premium = intrinsic + 0.4 * vol * sqrt(T) * notional, at least 0.1% of notional
    function quote(uint8 market, uint8 kind, uint64 strike, uint64 expiry, uint64 notional) public view returns (uint256 premium) {
        if (kind > 1 || !markets.isLive(market) || expiry < block.timestamp + 1 hours || expiry > block.timestamp + 30 days) revert BadArgs();
        uint256 s = markets.price(market);
        if (strike == 0 || strike * 10 < s * 7 || strike * 10 > s * 13) revert BadArgs(); // within 30% of spot
        premium = payoff(kind, strike, notional, s);
        uint256 t = Math.sqrt((expiry - block.timestamp) * 1e12 / YEAR); // sqrt(T) * 1e6
        premium += uint256(notional) * 4000 * markets.volBps(market) * t / (1e4 * 1e4 * 1e6);
        uint256 floor_ = uint256(notional) / 1000;
        if (premium < floor_) premium = floor_;
        if (premium > notional) premium = notional;
    }

    function payoff(uint8 kind, uint256 strike, uint256 notional, uint256 s) public pure returns (uint256 p) {
        if (kind == 0 && s > strike) p = notional * (s - strike) / strike;
        if (kind == 1 && s < strike) p = notional * (strike - s) / strike;
        if (p > notional) p = notional;
    }

    function terms(uint8 market, uint8 kind, uint64 strike, uint64 expiry, uint64 notional) public pure returns (uint256) {
        return Poseidon.h3(Poseidon.h3(market, kind, strike), expiry, notional);
    }

    function buy(bytes calldata proof, Buy calldata a) external returns (uint256 id) {
        if (pool.paused()) revert BadArgs();
        // the buyer proves the premium it pays; it must cover the live quote (time value only falls)
        uint256 premium = a.premium;
        if (premium < quote(a.market, a.kind, a.strike, a.expiry, a.notional)) revert BadArgs();
        (uint256 kx, uint256 ky) = pool.keeper();
        bytes32[] memory pi = new bytes32[](13);
        pi[0] = bytes32(a.root); pi[1] = bytes32(a.nf[0]); pi[2] = bytes32(a.nf[1]); pi[3] = bytes32(a.changeCm);
        pi[4] = bytes32(premium); pi[5] = bytes32(a.tag); pi[6] = bytes32(terms(a.market, a.kind, a.strike, a.expiry, a.notional));
        pi[7] = bytes32(kx); pi[8] = bytes32(ky); pi[9] = bytes32(a.encR[0]); pi[10] = bytes32(a.encR[1]);
        pi[11] = bytes32(a.ct[0]); pi[12] = bytes32(a.ct[1]);
        pool.checkRoot(a.root);
        pool.spend(a.nf[0]); pool.spend(a.nf[1]);
        _verify(buyVerifier, proof, pi);
        pool.houseDelta(premium, false);
        pool.reserve(a.notional, false);
        pool.record(a.notional, premium);
        pool.insert(a.changeCm);
        options.push(Option(a.tag, a.notional, a.strike, a.expiry, a.market, a.kind, true));
        id = options.length - 1;
        emit Bought(id, a.market, a.kind, a.strike, a.expiry, a.notional, premium, a.encR, a.ct);
    }

    /// after expiry, at the oracle price; anyone holding the opening (the keeper) can settle
    function settle(bytes calldata proof, uint256 id, uint256 payoutCm) external {
        Option storage o = options[id];
        if (!o.open) revert BadArgs();
        if (block.timestamp < o.expiry) revert NotExpired();
        uint256 s = markets.price(o.market);
        uint256 pay = payoff(o.kind, o.strike, o.notional, s);
        bytes32[] memory pi = new bytes32[](3);
        pi[0] = bytes32(o.tag); pi[1] = bytes32(pay); pi[2] = bytes32(payoutCm);
        _verify(settleVerifier, proof, pi);
        o.open = false;
        pool.reserve(o.notional, true);
        if (pay > 0) pool.houseDelta(pay, true);
        uint256 idx = pool.insert(payoutCm);
        emit Settled(id, s, pay, idx);
    }

    function settlement(uint256 id) external view returns (uint256 price, uint256 pay) {
        Option storage o = options[id];
        price = markets.price(o.market); pay = payoff(o.kind, o.strike, o.notional, price);
    }
    function count() external view returns (uint256) { return options.length; }
    function setVerifiers(IVerifier b, IVerifier s) external onlyOwner { buyVerifier = b; settleVerifier = s; }
}
