// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {LibPoseidon2Yul} from "./LibPoseidon2Yul.sol";

/// Poseidon2 (BN254, t=4) deployed once and linked, so modules do not each carry a copy.
library Poseidon {
    function h2(uint256 a, uint256 b) public pure returns (uint256) { return LibPoseidon2Yul.hash_2(a, b); }
    function h3(uint256 a, uint256 b, uint256 c) public pure returns (uint256) { return LibPoseidon2Yul.hash_3(a, b, c); }
}
