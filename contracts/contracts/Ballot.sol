// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IVerifier, IERC20} from "./lib/Common.sol";
import {Tree} from "./lib/Tree.sol";
import {Poseidon} from "./lib/Poseidon.sol";

/// Secret-ballot signal votes. Stake the token for a season to register a hidden voter key with
/// that weight; each proposal snapshots the voter tree, and a vote proves membership without
/// saying which voter it is. Stakes unlock when their season ends.
contract Ballot is Module {
    using Tree for Tree.T;
    uint256 internal constant D_VOTE = 7;

    IERC20 public token;
    IVerifier public verifier;
    uint256 public season;
    uint256 public seasonEnd;
    uint256 public minStake;
    mapping(uint256 => Tree.T) internal voters;          // season => voter tree
    mapping(uint256 => mapping(address => uint256)) public stakeOf; // season => staker => amount

    struct Proposal { uint256 root; uint64 end; uint64 season; uint256[3] tally; string text; }
    Proposal[] internal proposals;
    mapping(uint256 => bool) public voted;               // nullifiers

    event SeasonStarted(uint256 season, uint256 end);
    event Registered(uint256 indexed season, uint256 index, uint256 weight);
    event Proposed(uint256 indexed id, string text, uint256 end);
    event Voted(uint256 indexed id, uint256 choice, uint256 weight);

    error Closed();
    error UnknownRoot();
    error DoubleVote();

    function initialize(address owner_, IERC20 token_, IVerifier v, uint256 minStake_) external initializer {
        __Module_init(owner_);
        token = token_; verifier = v; minStake = minStake_;
    }

    function startSeason(uint256 end) external onlyOwner {
        if (block.timestamp < seasonEnd || end <= block.timestamp) revert BadArgs();
        season += 1; seasonEnd = end;
        voters[season].init();
        emit SeasonStarted(season, end);
    }

    /// @param pk your voter key (H(1, sk)); the leaf is H(7, pk, amount / 1e12)
    function register(uint256 pk, uint256 amount) external {
        if (season == 0 || block.timestamp >= seasonEnd || amount < minStake || pk >= P) revert BadArgs();
        if (!token.transferFrom(msg.sender, address(this), amount)) revert BadArgs();
        stakeOf[season][msg.sender] += amount;
        uint256 w = amount / 1e12; // vote weight in micro-tokens, so it fits the circuit's u64
        (uint256 idx,) = voters[season].insert(Poseidon.h3(D_VOTE, pk, w));
        emit Registered(season, idx, w);
    }

    function unstake(uint256 s) external {
        if (s == season && block.timestamp < seasonEnd) revert Closed();
        uint256 a = stakeOf[s][msg.sender];
        stakeOf[s][msg.sender] = 0;
        if (a == 0 || !token.transfer(msg.sender, a)) revert BadArgs();
    }

    function propose(string calldata text, uint64 end) external returns (uint256 id) {
        if (stakeOf[season][msg.sender] < minStake || end > seasonEnd || end <= block.timestamp) revert BadArgs();
        proposals.push();
        Proposal storage p = proposals[proposals.length - 1];
        p.root = voters[season].current(); p.end = end; p.season = uint64(season); p.text = text;
        id = proposals.length - 1;
        emit Proposed(id, text, end);
    }

    function vote(bytes calldata proof, uint256 id, uint256 choice, uint256 weight, uint256 nf) external {
        Proposal storage p = proposals[id];
        if (block.timestamp >= p.end) revert Closed();
        if (nf >= P || voted[nf]) revert DoubleVote();
        voted[nf] = true;
        bytes32[] memory pi = new bytes32[](5);
        pi[0] = bytes32(p.root); pi[1] = bytes32(id); pi[2] = bytes32(choice); pi[3] = bytes32(weight); pi[4] = bytes32(nf);
        _verify(verifier, proof, pi);
        p.tally[choice] += weight;
        emit Voted(id, choice, weight);
    }

    function proposal(uint256 id) external view returns (uint256 root, uint256 end, uint256 season_, uint256[3] memory tally, string memory text) {
        Proposal storage p = proposals[id];
        return (p.root, p.end, p.season, p.tally, p.text);
    }
    function count() external view returns (uint256) { return proposals.length; }
    function voterRoot() external view returns (uint256) { return voters[season].current(); }
    function voterCount() external view returns (uint256) { return voters[season].next; }
    function setVerifier(IVerifier v) external onlyOwner { verifier = v; }
}
