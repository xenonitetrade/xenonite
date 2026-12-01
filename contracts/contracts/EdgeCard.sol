// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IVerifier} from "./lib/Common.sol";
import {Tree} from "./lib/Tree.sol";

/// Edge Cards and the Showdown: a tree of every closed position (commit + realized PnL), and
/// cards proving the combined PnL of up to four of them, owned privately, shown under any address.
contract EdgeCard is Module {
    using Tree for Tree.T;

    uint256 public constant SEASON = 7 days;

    Tree.T internal closed;
    IVerifier public verifier;
    mapping(address => bool) public recorder;
    mapping(uint256 => bool) public spent;

    struct Card { uint256 pnlAbs; bool pnlNeg; uint8 count; uint64 at; }
    mapping(uint256 => mapping(address => Card)) public best; // season => recipient => best card

    event Recorded(uint256 indexed index, uint256 leaf, uint256 root);
    event CardMinted(uint256 indexed season, address indexed recipient, uint256 pnlAbs, bool pnlNeg, uint256 count);

    error UnknownRoot();
    error DoubleSpend();
    error NotRecorder();

    function initialize(address owner_, IVerifier v) external initializer {
        __Module_init(owner_);
        verifier = v;
        closed.init();
    }

    function record(uint256 leaf) external {
        if (!recorder[msg.sender]) revert NotRecorder();
        (uint256 idx, uint256 root) = closed.insert(leaf);
        emit Recorded(idx, leaf, root);
    }

    function season() public view returns (uint256) { return block.timestamp / SEASON; }

    function mint(bytes calldata proof, uint256 root, address recipient, uint256 totalAbs, bool totalNeg, uint256 count, uint256[4] calldata nf) external {
        if (!closed.known(root)) revert UnknownRoot();
        if (count == 0 || count > 4) revert BadArgs();
        uint256 s = season();
        bytes32[] memory pi = new bytes32[](10);
        pi[0] = bytes32(root); pi[1] = bytes32(s); pi[2] = bytes32(uint256(uint160(recipient)));
        pi[3] = bytes32(totalAbs); pi[4] = bytes32(uint256(totalNeg ? 1 : 0)); pi[5] = bytes32(count);
        for (uint256 i = 0; i < 4; i++) {
            if (nf[i] >= P) revert BadField();
            if (spent[nf[i]]) revert DoubleSpend();
            spent[nf[i]] = true;
            pi[6 + i] = bytes32(nf[i]);
        }
        _verify(verifier, proof, pi);
        Card storage c = best[s][recipient];
        bool better = c.at == 0 || _gt(totalAbs, totalNeg, c.pnlAbs, c.pnlNeg);
        if (better) { c.pnlAbs = totalAbs; c.pnlNeg = totalNeg; c.count = uint8(count); c.at = uint64(block.timestamp); }
        emit CardMinted(s, recipient, totalAbs, totalNeg, count);
    }

    function _gt(uint256 a, bool an, uint256 b, bool bn) internal pure returns (bool) {
        if (an != bn) return bn;          // positive beats negative
        return an ? a < b : a > b;
    }

    function currentRoot() external view returns (uint256) { return closed.current(); }
    function size() external view returns (uint256) { return closed.next; }
    function setRecorder(address r, bool on) external onlyOwner { recorder[r] = on; }
    function setVerifier(IVerifier v) external onlyOwner { verifier = v; }
}
