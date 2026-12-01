require("@nomicfoundation/hardhat-ethers");
module.exports = {
  solidity: { version: "0.8.28", settings: { optimizer: { enabled: true, runs: 1 }, viaIR: false, evmVersion: "cancun" } },
  networks: {
    hardhat: { allowUnlimitedContractSize: false, blockGasLimit: 100_000_000 },
    local: { url: "http://127.0.0.1:8545" },
    robinhood: {
      url: process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com", chainId: 4663,
      accounts: process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [],
    },
  },
};
