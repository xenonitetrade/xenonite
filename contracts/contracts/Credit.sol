// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IVerifier} from "./lib/Common.sol";
import {Pool} from "./Pool.sol";
import {Markets} from "./Markets.sol";

/// Credit: lock ETH, borrow USDG from the house straight into a hidden note, repay from hidden
/// notes and send the ETH to any address. Loans are tagged H(5, pk, salt); only that key repays.
/// Under 80% collateral value / debt the keeper liquidates and the ETH goes to the house.
contract Credit is Module {
    Pool public pool;
    Markets public markets;
    IVerifier public repayVerifier;
    uint256 public ethMarket;
    uint256 public ltvBps;       // max borrow, 50%
    uint256 public liqBps;       // liquidation threshold, 80%
    uint256 public aprBps;       // interest, 8%
    uint256 public houseEth;     // seized collateral

    struct Loan { uint256 tag; uint128 eth; uint64 debt; uint64 start; bool open; }
    Loan[] public loans;

    event Borrowed(uint256 indexed id, uint256 eth, uint256 debt, uint256 noteIndex);
    event Repaid(uint256 indexed id, uint256 owed, address to);
    event LoanLiquidated(uint256 indexed id, uint256 eth, uint256 owed);

    error Unhealthy();

    function initialize(address owner_, Pool pool_, Markets markets_, IVerifier r, uint256 ethMarket_) external initializer {
        __Module_init(owner_);
        pool = pool_; markets = markets_; repayVerifier = r; ethMarket = ethMarket_;
        ltvBps = 5000; liqBps = 8000; aprBps = 800;
    }

    /// value of `eth` wei in USDG (6 decimals)
    function value(uint256 eth) public view returns (uint256) { return eth * markets.price(ethMarket) / 1e20; }

    function owed(uint256 id) public view returns (uint256) {
        Loan storage l = loans[id];
        return l.debt + uint256(l.debt) * aprBps * (block.timestamp - l.start) / (10_000 * 365 days) + 1;
    }

    /// @param inner H(pk, salt) for the note that receives the USDG
    /// @param tag   H(5, pk, loan_salt), needed to repay
    function borrow(uint256 inner, uint256 tag, uint64 debt) external payable returns (uint256 id) {
        if (pool.paused() || debt == 0 || tag >= P || msg.value == 0) revert BadArgs();
        if (uint256(debt) * 10_000 > value(msg.value) * ltvBps) revert Unhealthy();
        uint256 idx = pool.lendToNote(inner, debt);
        loans.push(Loan(tag, uint128(msg.value), debt, uint64(block.timestamp), true));
        id = loans.length - 1;
        emit Borrowed(id, msg.value, debt, idx);
    }

    /// repay with a proof; `amount` may exceed the live debt (to cover interest while proving)
    function repay(bytes calldata proof, uint256 id, uint256 root, uint256[2] calldata nf, uint256 changeCm, uint256 amount, address payable to) external {
        Loan storage l = loans[id];
        if (!l.open || amount < owed(id)) revert BadArgs();
        bytes32[] memory pi = new bytes32[](7);
        pi[0] = bytes32(root); pi[1] = bytes32(nf[0]); pi[2] = bytes32(nf[1]); pi[3] = bytes32(changeCm);
        pi[4] = bytes32(amount); pi[5] = bytes32(l.tag); pi[6] = bytes32(uint256(uint160(address(to))));
        pool.checkRoot(root);
        pool.spend(nf[0]); pool.spend(nf[1]);
        _verify(repayVerifier, proof, pi);
        pool.insert(changeCm);
        pool.houseDelta(amount, false);
        l.open = false;
        uint256 eth = l.eth;
        (bool ok,) = to.call{value: eth}("");
        if (!ok) revert BadArgs();
        emit Repaid(id, amount, to);
    }

    function healthy(uint256 id) public view returns (bool) {
        Loan storage l = loans[id];
        return value(l.eth) * liqBps >= owed(id) * 10_000;
    }

    function liquidate(uint256 id) external {
        Loan storage l = loans[id];
        if (!l.open || healthy(id)) revert BadArgs();
        l.open = false;
        houseEth += l.eth;
        emit LoanLiquidated(id, l.eth, owed(id));
    }

    function count() external view returns (uint256) { return loans.length; }
    function setParams(uint256 ltv, uint256 liq, uint256 apr) external onlyOwner { ltvBps = ltv; liqBps = liq; aprBps = apr; }
    function setVerifier(IVerifier r) external onlyOwner { repayVerifier = r; }
    function withdrawEth(address payable to, uint256 amount) external onlyOwner {
        houseEth -= amount;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert BadArgs();
    }
}
