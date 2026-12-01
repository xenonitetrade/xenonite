// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IVerifier, Risk} from "./lib/Common.sol";
import {Pool} from "./Pool.sol";
import {Markets} from "./Markets.sol";

/// Cross margin: one hidden collateral balance backs up to four public legs.
/// Each update proves new = old + deposit + realized - fees - withdraw and that the account
/// still meets 10% initial margin on what stays open. The keeper liquidates under 5%.
contract Cross is Module {
    uint256 public constant LEGS = 4;

    Pool public pool;
    Markets public markets;
    IVerifier public updateVerifier;
    IVerifier public liqVerifier;

    struct Leg { uint64 notional; uint64 entry; uint8 market; uint8 side; bool open; }
    struct Account { uint256 inner; bool live; Leg[LEGS] legs; }
    Account[] internal accounts;

    struct Update {
        uint256 id;            // type(uint256).max opens a new account
        uint8 op;              // 0 none, 1 open leg, 2 close leg
        uint8 leg;             // slot for the op
        uint8 market; uint8 side; uint64 notional;
        uint256 root; uint256 nf; uint256 newInner; uint256 deposit; uint256 changeCm;
        uint256 withdraw; uint256 payoutCm; uint256[2] encR; uint256[3] ct;
    }

    event AccountUpdated(uint256 indexed id, uint256 inner, uint8 op, uint8 leg, uint256 price, uint256 deltaAbs, bool deltaNeg, uint256[2] encR, uint256[3] ct);
    event LegOpened(uint256 indexed id, uint8 leg, uint8 market, uint8 side, uint256 notional, uint256 entry);
    event LegClosed(uint256 indexed id, uint8 leg, uint256 exit, uint256 pnlAbs, bool pnlNeg);
    event Liquidated(uint256 indexed id, uint256 seized);

    function initialize(address owner_, Pool pool_, Markets markets_, IVerifier u, IVerifier l) external initializer {
        __Module_init(owner_);
        pool = pool_; markets = markets_; updateVerifier = u; liqVerifier = l;
    }

    function update(bytes calldata proof, Update calldata a) external returns (uint256 id) {
        uint256 oldInner;
        if (a.id == type(uint256).max) {
            accounts.push(); id = accounts.length - 1;
        } else {
            id = a.id;
            if (!accounts[id].live) revert BadArgs();
            oldInner = accounts[id].inner;
        }
        Account storage acc = accounts[id];
        if (a.op > 2 || a.leg >= LEGS) revert BadArgs();

        // apply the leg change at the oracle price; delta = realized pnl - fees
        uint256 dAbs; bool dNeg; uint256 price;
        if (a.op == 1) {
            Leg storage l = acc.legs[a.leg];
            if (l.open || a.side > 1 || a.notional == 0 || !markets.isLive(a.market)) revert BadArgs();
            price = markets.price(a.market);
            l.open = true; l.market = a.market; l.side = a.side; l.notional = a.notional; l.entry = uint64(price);
            (dAbs, dNeg) = (Risk.fee(a.notional), true);
            pool.reserve(a.notional, false);
            pool.record(a.notional, dAbs);
            emit LegOpened(id, a.leg, a.market, a.side, a.notional, price);
        } else if (a.op == 2) {
            Leg storage l = acc.legs[a.leg];
            if (!l.open) revert BadArgs();
            price = markets.price(l.market);
            (uint256 pAbs, bool pNeg) = Risk.pnl(l.side, l.notional, l.entry, price);
            uint256 f = Risk.fee(l.notional);
            (dAbs, dNeg) = Risk.add(pAbs, pNeg, f, true);
            l.open = false;
            pool.reserve(l.notional, true);
            pool.record(l.notional, f);
            emit LegClosed(id, a.leg, price, pAbs, pNeg);
        }
        // the house is the other side of every realized cent
        if (dAbs != 0) pool.houseDelta(dAbs, !dNeg);

        (uint256 uAbs, bool uNeg, uint256 notionalSum,) = _marks(acc);
        uint256 req = notionalSum * Risk.IM_BPS / 10_000;

        {
            (uint256 kx, uint256 ky) = pool.keeper();
            bytes32[] memory pi = new bytes32[](20);
            pi[0] = bytes32(a.root); pi[1] = bytes32(a.nf); pi[2] = bytes32(oldInner); pi[3] = bytes32(a.newInner);
            pi[4] = bytes32(a.deposit); pi[5] = bytes32(a.changeCm); pi[6] = bytes32(a.withdraw); pi[7] = bytes32(a.payoutCm);
            pi[8] = bytes32(dAbs); pi[9] = bytes32(uint256(dNeg ? 1 : 0)); pi[10] = bytes32(uAbs); pi[11] = bytes32(uint256(uNeg ? 1 : 0));
            pi[12] = bytes32(req); pi[13] = bytes32(kx); pi[14] = bytes32(ky); pi[15] = bytes32(a.encR[0]); pi[16] = bytes32(a.encR[1]);
            pi[17] = bytes32(a.ct[0]); pi[18] = bytes32(a.ct[1]); pi[19] = bytes32(a.ct[2]);
            pool.checkRoot(a.root);
            pool.spend(a.nf);
            _verify(updateVerifier, proof, pi);
        }
        pool.insert(a.changeCm);
        if (a.withdraw > 0) pool.insert(a.payoutCm);
        acc.inner = a.newInner; acc.live = true;
        emit AccountUpdated(id, a.newInner, a.op, a.leg, price, dAbs, dNeg, a.encR, a.ct);
    }

    /// keeper: equity under 5% maintenance -> every leg closes and the collateral goes to the house
    function liquidate(bytes calldata proof, uint256 id, uint256 seized) external {
        Account storage acc = accounts[id];
        if (!acc.live) revert BadArgs();
        (uint256 uAbs, bool uNeg, uint256 notionalSum, uint256 feeSum) = _marks(acc);
        bytes32[] memory pi = new bytes32[](6);
        pi[0] = bytes32(acc.inner); pi[1] = bytes32(uAbs); pi[2] = bytes32(uint256(uNeg ? 1 : 0));
        pi[3] = bytes32(feeSum); pi[4] = bytes32(notionalSum * Risk.MM_BPS / 10_000); pi[5] = bytes32(seized);
        _verify(liqVerifier, proof, pi);
        for (uint256 i = 0; i < LEGS; i++) if (acc.legs[i].open) { acc.legs[i].open = false; pool.reserve(acc.legs[i].notional, true); }
        acc.live = false; acc.inner = 0;
        pool.houseDelta(seized, false);
        emit Liquidated(id, seized);
    }

    /// unrealized PnL of the open legs at the oracle, their notional and their closing fees
    function _marks(Account storage acc) internal view returns (uint256 uAbs, bool uNeg, uint256 notionalSum, uint256 feeSum) {
        for (uint256 i = 0; i < LEGS; i++) {
            Leg storage l = acc.legs[i];
            if (!l.open) continue;
            (uint256 pAbs, bool pNeg) = Risk.pnl(l.side, l.notional, l.entry, markets.price(l.market));
            (uAbs, uNeg) = Risk.add(uAbs, uNeg, pAbs, pNeg);
            notionalSum += l.notional;
            feeSum += Risk.fee(l.notional);
        }
    }

    function marks(uint256 id) external view returns (uint256 uAbs, bool uNeg, uint256 notionalSum, uint256 feeSum) { return _marks(accounts[id]); }
    function account(uint256 id) external view returns (uint256 inner, bool live_, Leg[LEGS] memory legs) { Account storage a = accounts[id]; return (a.inner, a.live, a.legs); }
    function count() external view returns (uint256) { return accounts.length; }
    function setVerifiers(IVerifier u, IVerifier l) external onlyOwner { updateVerifier = u; liqVerifier = l; }
}
