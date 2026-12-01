// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IERC20} from "./lib/Common.sol";
import {Pool} from "./Pool.sol";

interface IUniversalRouter { function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable; }

/// Swap stock tokens in and out of the hidden stack through Uniswap v3 on Robinhood Chain.
/// Out: a withdraw proof whose recipient is H(this, token, minOut, to) pays USDG here, and the
/// router sends the token to `to`. In: a token is sold for USDG and lands as a new hidden note.
contract Swap is Module {
    bytes1 internal constant V3_SWAP_EXACT_IN = 0x00;

    Pool public pool;
    IERC20 public usdg;
    IUniversalRouter public router;
    mapping(address => uint24) public poolFee; // token => v3 fee tier against USDG (0 = not listed)

    event SwappedOut(address indexed token, uint256 usdgIn, address to);
    event SwappedIn(address indexed token, uint256 amountIn, uint256 usdgOut, uint256 noteIndex);
    event Listed(address token, uint24 fee);

    function initialize(address owner_, Pool pool_, IERC20 usdg_, IUniversalRouter router_) external initializer {
        __Module_init(owner_);
        pool = pool_; usdg = usdg_; router = router_;
    }

    function intent(address token, uint256 minOut, address to) public view returns (uint256) {
        return uint256(keccak256(abi.encode(block.chainid, address(this), token, minOut, to))) % P;
    }

    function swapOut(bytes calldata proof, uint256 root, uint256[2] calldata nf, uint256 amount, uint256 relayFee, uint256 changeCm, address token, uint256 minOut, address to) external {
        uint24 fee = poolFee[token];
        if (fee == 0 || amount == 0) revert BadArgs();
        pool.spendToModule(proof, root, nf, intent(token, minOut, to), amount, relayFee, changeCm, msg.sender);
        _swap(address(usdg), fee, token, amount, minOut, to);
        emit SwappedOut(token, amount, to);
    }

    function swapIn(address token, uint256 amountIn, uint256 minOut, uint256 inner) external returns (uint256 idx) {
        uint24 fee = poolFee[token];
        if (fee == 0 || amountIn == 0) revert BadArgs();
        if (!IERC20(token).transferFrom(msg.sender, address(this), amountIn)) revert BadArgs();
        uint256 before = usdg.balanceOf(address(this));
        _swap(token, fee, address(usdg), amountIn, minOut, address(this));
        uint256 out = usdg.balanceOf(address(this)) - before;
        if (out < minOut || out > pool.depositCap()) revert BadArgs();
        if (!usdg.transfer(address(pool), out)) revert BadArgs();
        idx = pool.depositFromModule(inner, out);
        emit SwappedIn(token, amountIn, out, idx);
    }

    function _swap(address tokenIn, uint24 fee, address tokenOut, uint256 amountIn, uint256 minOut, address recipient) internal {
        if (!IERC20(tokenIn).transfer(address(router), amountIn)) revert BadArgs();
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(recipient, amountIn, minOut, abi.encodePacked(tokenIn, fee, tokenOut), false);
        router.execute(abi.encodePacked(V3_SWAP_EXACT_IN), inputs, block.timestamp);
    }

    function list(address token, uint24 fee) external onlyOwner { poolFee[token] = fee; emit Listed(token, fee); }
    function setRouter(IUniversalRouter r) external onlyOwner { router = r; }
}
