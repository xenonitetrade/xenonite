// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IVerifier, IERC20} from "./lib/Common.sol";
import {Tree} from "./lib/Tree.sol";
import {Poseidon} from "./lib/Poseidon.sol";

/// @title XENONITE Pool: the shielded USDG pool and the house book.
/// Holds every USDG, the note tree and the nullifier set. Product modules (Perps, Cross, Options,
/// Credit, Swap) are allow-listed and move value only through the functions in "module API".
contract Pool is Module {
    using Tree for Tree.T;

    IERC20 public usdg;
    IVerifier public withdrawVerifier;
    Tree.T internal tree;
    mapping(uint256 => bool) public spent;
    mapping(address => bool) public isModule;

    uint256 public house;      // USDG owned by the house book
    uint256 public reserved;   // the most the house can owe across open products
    uint256 public volume;
    uint256 public fees;
    uint256 public depositCap;
    bool public paused;
    uint256 public keeperX;
    uint256 public keeperY;
    uint256 public userFunds;  // USDG held for notes (deposits in, withdrawals out); checked against tvlCap
    uint256 public tvlCap;     // 0 = no limit

    event Leaf(uint256 indexed index, uint256 leaf, uint256 root);
    event Deposited(uint256 indexed index, uint256 amount);
    event Spent(uint256 nullifier);
    event Withdrawn(address indexed recipient, uint256 amount, uint256 relayFee);
    event HouseFunded(address indexed from, uint256 amount);
    event HouseWithdrawn(address indexed to, uint256 amount);
    event ModuleSet(address module, bool on);
    event KeeperKey(uint256 x, uint256 y);

    error UnknownRoot();
    error DoubleSpend();
    error HouseShort();
    error NotModule();
    error Paused();
    error TvlCap();

    modifier onlyModule() { if (!isModule[msg.sender]) revert NotModule(); _; }
    modifier live() { if (paused) revert Paused(); _; }

    function initialize(address owner_, IERC20 usdg_, IVerifier withdrawVerifier_, uint256 kx, uint256 ky) external initializer {
        __Module_init(owner_);
        usdg = usdg_; withdrawVerifier = withdrawVerifier_;
        keeperX = kx; keeperY = ky;
        depositCap = 500e6;
        tvlCap = 25_000e6;
        tree.init();
    }

    // ================= users =================

    /// @param inner H(pk, salt); the note becomes H(amount, inner)
    function deposit(uint256 inner, uint256 amount) external live {
        if (inner >= P || amount == 0 || amount > depositCap) revert BadArgs();
        if (tvlCap != 0 && userFunds + amount > tvlCap) revert TvlCap();
        if (!usdg.transferFrom(msg.sender, address(this), amount)) revert BadArgs();
        userFunds += amount;
        uint256 idx = _insert(Poseidon.h2(amount, inner));
        emit Deposited(idx, amount);
    }

    function withdraw(bytes calldata proof, uint256 root, uint256[2] calldata nf, address recipient, uint256 amount, uint256 relayFee, uint256 changeCm) external {
        _withdraw(proof, root, nf, uint256(uint160(recipient)), amount, relayFee, changeCm);
        if (amount > 0) _pay(recipient, amount);
        if (relayFee > 0) _pay(msg.sender, relayFee);
        _out(amount + relayFee);
        emit Withdrawn(recipient, amount, relayFee);
    }

    function fundHouse(uint256 amount) external {
        if (!usdg.transferFrom(msg.sender, address(this), amount)) revert BadArgs();
        house += amount;
        emit HouseFunded(msg.sender, amount);
    }

    // ================= module API =================

    /// A withdraw proof whose recipient field is an intent hash the module computed from its own
    /// parameters; the USDG goes to the module, which then does what the intent says.
    function spendToModule(bytes calldata proof, uint256 root, uint256[2] calldata nf, uint256 intent, uint256 amount, uint256 relayFee, uint256 changeCm, address relayer) external onlyModule {
        _withdraw(proof, root, nf, intent, amount, relayFee, changeCm);
        if (amount > 0) _pay(msg.sender, amount);
        if (relayFee > 0) _pay(relayer, relayFee);
        _out(amount + relayFee);
    }

    /// A module that already sent `amount` USDG here credits it to a new note H(amount, inner).
    function depositFromModule(uint256 inner, uint256 amount) external onlyModule returns (uint256 idx) {
        if (inner >= P || amount == 0) revert BadArgs();
        userFunds += amount;
        idx = _insert(Poseidon.h2(amount, inner));
        emit Deposited(idx, amount);
    }

    function checkRoot(uint256 r) external view { if (!tree.known(r)) revert UnknownRoot(); }
    function spend(uint256 n) external onlyModule { _spend(n); }
    function insert(uint256 leaf) external onlyModule returns (uint256) { return _insert(leaf); }

    /// house += delta (signed); reverts if the house would go negative
    function houseDelta(uint256 abs, bool neg) external onlyModule {
        if (neg) { if (house < abs) revert HouseShort(); house -= abs; } else house += abs;
    }
    /// reserve or release worst-case liability; reserving needs free liquidity
    function reserve(uint256 amount, bool release) external onlyModule {
        if (release) reserved -= amount;
        else { if (house < reserved + amount) revert HouseShort(); reserved += amount; }
    }
    function record(uint256 vol, uint256 fee) external onlyModule { volume += vol; fees += fee; }
    /// house lends USDG out of the pool as a fresh note (credit)
    function lendToNote(uint256 inner, uint256 amount) external onlyModule returns (uint256 idx) {
        if (house < reserved + amount) revert HouseShort();
        house -= amount;
        idx = _insert(Poseidon.h2(amount, inner));
        emit Deposited(idx, amount);
    }
    function free() public view returns (uint256) { return house > reserved ? house - reserved : 0; }

    // ================= admin (Timelock) =================

    function setModule(address m, bool on) external onlyOwner { isModule[m] = on; emit ModuleSet(m, on); }
    function setKeeperKey(uint256 x, uint256 y) external onlyOwner { keeperX = x; keeperY = y; emit KeeperKey(x, y); }
    function setDepositCap(uint256 cap) external onlyOwner { depositCap = cap; }
    function setTvlCap(uint256 cap) external onlyOwner { tvlCap = cap; }
    function setPaused(bool p) external onlyOwner { paused = p; }
    function setWithdrawVerifier(IVerifier v) external onlyOwner { withdrawVerifier = v; }
    function withdrawHouse(address to, uint256 amount) external onlyOwner {
        if (house < reserved + amount) revert HouseShort();
        house -= amount; _pay(to, amount);
        emit HouseWithdrawn(to, amount);
    }

    // ================= views =================

    function currentRoot() external view returns (uint256) { return tree.current(); }
    function isKnownRoot(uint256 r) external view returns (bool) { return tree.known(r); }
    function nextIndex() external view returns (uint256) { return tree.next; }
    function keeper() external view returns (uint256, uint256) { return (keeperX, keeperY); }

    // ================= internals =================

    function _withdraw(bytes calldata proof, uint256 root, uint256[2] calldata nf, uint256 recipientField, uint256 amount, uint256 relayFee, uint256 changeCm) internal {
        if (!tree.known(root)) revert UnknownRoot();
        _spend(nf[0]); _spend(nf[1]);
        bytes32[] memory pi = new bytes32[](7);
        pi[0] = bytes32(root); pi[1] = bytes32(nf[0]); pi[2] = bytes32(nf[1]); pi[3] = bytes32(recipientField);
        pi[4] = bytes32(amount); pi[5] = bytes32(relayFee); pi[6] = bytes32(changeCm);
        _verify(withdrawVerifier, proof, pi);
        _insert(changeCm);
    }

    function _spend(uint256 n) internal {
        if (n >= P) revert BadField();
        if (spent[n]) revert DoubleSpend();
        spent[n] = true;
        emit Spent(n);
    }

    function _insert(uint256 leaf) internal returns (uint256 idx) {
        uint256 root;
        (idx, root) = tree.insert(leaf);
        emit Leaf(idx, leaf, root);
    }

    function _out(uint256 a) internal { userFunds = userFunds > a ? userFunds - a : 0; }
    function _pay(address to, uint256 amount) internal { if (!usdg.transfer(to, amount)) revert BadArgs(); }
}
