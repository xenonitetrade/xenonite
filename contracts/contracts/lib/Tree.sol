// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Poseidon} from "./Poseidon.sol";

/// Incremental Poseidon2 Merkle tree (depth 20) with the last 64 roots, as storage struct.
library Tree {
    uint256 internal constant P = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001;
    uint256 internal constant DEPTH = 20;
    uint256 internal constant ROOTS = 64;

    struct T {
        uint256 next;
        uint256 rootIndex;
        uint256[DEPTH] zeros;
        uint256[DEPTH] filled;
        uint256[ROOTS] roots;
    }

    error TreeFull();
    error BadField();

    function init(T storage t) internal {
        uint256 z = 0;
        for (uint256 i = 0; i < DEPTH; i++) { t.zeros[i] = z; t.filled[i] = z; z = Poseidon.h2(z, z); }
        t.roots[0] = z;
    }

    function insert(T storage t, uint256 leaf) internal returns (uint256 idx, uint256 root) {
        if (leaf >= P) revert BadField();
        idx = t.next;
        if (idx >= 1 << DEPTH) revert TreeFull();
        uint256 node = leaf;
        uint256 i = idx;
        for (uint256 d = 0; d < DEPTH; d++) {
            if (i & 1 == 0) { t.filled[d] = node; node = Poseidon.h2(node, t.zeros[d]); }
            else { node = Poseidon.h2(t.filled[d], node); }
            i >>= 1;
        }
        t.rootIndex = (t.rootIndex + 1) % ROOTS;
        t.roots[t.rootIndex] = node;
        t.next = idx + 1;
        root = node;
    }

    function current(T storage t) internal view returns (uint256) { return t.roots[t.rootIndex]; }

    function known(T storage t, uint256 r) internal view returns (bool) {
        if (r == 0) return false;
        for (uint256 i = 0; i < ROOTS; i++) if (t.roots[i] == r) return true;
        return false;
    }
}
