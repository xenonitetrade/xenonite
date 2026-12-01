// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";

interface IVerifier {
    function verify(bytes calldata proof, bytes32[] calldata publicInputs) external view returns (bool);
}

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address a) external view returns (uint256);
    function approve(address s, uint256 a) external returns (bool);
}

interface IFeed {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
    function decimals() external view returns (uint8);
}

/// Every XENONITE contract is a UUPS proxy owned by the Timelock (which the Multisig drives).
abstract contract Module is Initializable, OwnableUpgradeable, UUPSUpgradeable {
    uint256 internal constant P = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001;

    error BadField();
    error BadProof();
    error BadArgs();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() { _disableInitializers(); }

    function __Module_init(address owner_) internal onlyInitializing {
        __Ownable_init(owner_);
        __UUPSUpgradeable_init();
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    function _verify(IVerifier v, bytes calldata proof, bytes32[] memory pi) internal view {
        for (uint256 i = 0; i < pi.length; i++) if (uint256(pi[i]) >= P) revert BadField();
        if (!v.verify(proof, pi)) revert BadProof();
    }
}

library Risk {
    uint256 internal constant FEE_BPS = 8;
    uint256 internal constant MM_BPS = 500;
    uint256 internal constant IM_BPS = 1000;

    function fee(uint256 notional) internal pure returns (uint256) { return notional * FEE_BPS / 10_000; }

    /// PnL of a leg, capped at 100% of notional
    function pnl(uint256 side, uint256 notional, uint256 entry, uint256 exit) internal pure returns (uint256 abs, bool neg) {
        bool up = exit >= entry;
        abs = notional * (up ? exit - entry : entry - exit) / entry;
        if (abs > notional) abs = notional;
        neg = (side == 0) != up && abs != 0;
    }

    /// signed add on (abs, neg) pairs
    function add(uint256 a, bool an, uint256 b, bool bn) internal pure returns (uint256, bool) {
        if (an == bn) return (a + b, an && a + b != 0);
        if (a >= b) return (a - b, an && a != b);
        return (b - a, bn);
    }
}
