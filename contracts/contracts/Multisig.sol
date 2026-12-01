// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// Minimal M-of-N multisig (the Council). It is the only proposer and executor on the Timelock.
contract Multisig {
    address[] public owners;
    mapping(address => bool) public isOwner;
    uint256 public threshold;

    struct Tx { address to; uint256 value; bytes data; bool done; uint256 approvals; }
    Tx[] public txs;
    mapping(uint256 => mapping(address => bool)) public approved;

    event Submitted(uint256 indexed id, address to, uint256 value, bytes data);
    event Approved(uint256 indexed id, address owner);
    event Executed(uint256 indexed id);

    error NotOwner();
    error Bad();

    modifier onlyOwner() { if (!isOwner[msg.sender]) revert NotOwner(); _; }

    constructor(address[] memory owners_, uint256 threshold_) {
        if (threshold_ == 0 || threshold_ > owners_.length) revert Bad();
        for (uint256 i = 0; i < owners_.length; i++) {
            if (owners_[i] == address(0) || isOwner[owners_[i]]) revert Bad();
            isOwner[owners_[i]] = true;
        }
        owners = owners_; threshold = threshold_;
    }

    receive() external payable {}

    function submit(address to, uint256 value, bytes calldata data) external onlyOwner returns (uint256 id) {
        txs.push(Tx(to, value, data, false, 0));
        id = txs.length - 1;
        emit Submitted(id, to, value, data);
        _approve(id);
    }

    function approve(uint256 id) external onlyOwner { _approve(id); }

    function _approve(uint256 id) internal {
        if (approved[id][msg.sender] || txs[id].done) revert Bad();
        approved[id][msg.sender] = true;
        txs[id].approvals += 1;
        emit Approved(id, msg.sender);
        if (txs[id].approvals >= threshold) _execute(id);
    }

    function _execute(uint256 id) internal {
        Tx storage t = txs[id];
        t.done = true;
        (bool ok, bytes memory ret) = t.to.call{value: t.value}(t.data);
        if (!ok) assembly { revert(add(ret, 32), mload(ret)) }
        emit Executed(id);
    }

    function count() external view returns (uint256) { return txs.length; }
    function getOwners() external view returns (address[] memory) { return owners; }
}
