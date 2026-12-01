// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Module, IFeed} from "./lib/Common.sol";

/// Chainlink feeds shared by every product. Prices come back with 8 decimals.
contract Markets is Module {
    struct Market { address feed; uint32 maxAge; bool live; uint16 volBps; string symbol; }
    Market[] public markets;

    event MarketSet(uint256 indexed id, string symbol, address feed, uint32 maxAge, bool live, uint16 volBps);
    error Price();

    function initialize(address owner_) external initializer { __Module_init(owner_); }

    function setMarket(uint256 id, string calldata symbol, address feed, uint32 maxAge, bool isLive, uint16 volBps) external onlyOwner {
        if (id == markets.length) markets.push();
        Market storage m = markets[id];
        m.symbol = symbol; m.feed = feed; m.maxAge = maxAge; m.live = isLive; m.volBps = volBps;
        emit MarketSet(id, symbol, feed, maxAge, isLive, volBps);
    }

    function count() external view returns (uint256) { return markets.length; }
    function isLive(uint256 id) external view returns (bool) { return id < markets.length && markets[id].live; }
    function volBps(uint256 id) external view returns (uint256) { return markets[id].volBps; }

    function price(uint256 id) public view returns (uint256) {
        Market storage m = markets[id];
        (, int256 ans,, uint256 at,) = IFeed(m.feed).latestRoundData();
        if (ans <= 0 || (m.maxAge != 0 && block.timestamp > at + m.maxAge)) revert Price();
        uint8 d = IFeed(m.feed).decimals();
        uint256 a = uint256(ans);
        return d == 8 ? a : d > 8 ? a / 10 ** (d - 8) : a * 10 ** (8 - d);
    }
}
