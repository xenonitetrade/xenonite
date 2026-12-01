// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Pulled in so their artifacts are built: modules sit behind ERC1967 proxies owned by the Timelock.
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
