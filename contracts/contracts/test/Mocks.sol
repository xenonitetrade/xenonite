// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

contract MockToken {
    string public name;
    string public symbol;
    uint8 public decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    constructor(string memory n, string memory s, uint8 d) { name = n; symbol = s; decimals = d; }
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract MockUSDG is MockToken {
    constructor() MockToken("Mock USDG", "USDG", 6) {}
}

contract MockFeed {
    int256 public answer;
    uint256 public updatedAt;
    uint8 public constant decimals = 8;
    constructor(int256 a) { answer = a; updatedAt = block.timestamp; }
    function set(int256 a) external { answer = a; updatedAt = block.timestamp; }
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

/// Uniswap Universal Router stand-in: V3_SWAP_EXACT_IN with payerIsUser = false, single hop,
/// priced by `rate` (tokenOut per tokenIn, 1e18 fixed point) set per pair.
contract MockRouter {
    mapping(address => mapping(address => uint256)) public rate;
    function setRate(address a, address b, uint256 r) external { rate[a][b] = r; }
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256) external payable {
        require(commands.length == 1 && commands[0] == 0x00, "cmd");
        (address recipient, uint256 amountIn, uint256 minOut, bytes memory path, bool payerIsUser) = abi.decode(inputs[0], (address, uint256, uint256, bytes, bool));
        require(!payerIsUser && path.length == 43, "path");
        address tIn; address tOut;
        assembly { tIn := shr(96, mload(add(path, 32))) tOut := shr(96, mload(add(path, 55))) }
        uint256 out = amountIn * rate[tIn][tOut] / 1e18;
        require(out >= minOut, "slippage");
        MockToken(tOut).transfer(recipient, out);
    }
}
