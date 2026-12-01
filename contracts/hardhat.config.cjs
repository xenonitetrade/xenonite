require("@nomicfoundation/hardhat-ethers");
const ir = { version: "0.8.28", settings: { optimizer: { enabled: true, runs: 1 }, viaIR: true, evmVersion: "cancun" } };
module.exports = {
  solidity: {
    compilers: [{ version: "0.8.28", settings: { optimizer: { enabled: true, runs: 1 }, viaIR: false, evmVersion: "cancun" } }],
    // product modules use the IR pipeline (stack depth); the generated verifiers keep the legacy one
    overrides: Object.fromEntries(["Pool", "Perps", "Cross", "Options", "Credit", "Swap", "Ballot", "EdgeCard", "Markets", "Multisig"].map((n) => [`contracts/${n}.sol`, ir])),
  },
  networks: {
    hardhat: { allowUnlimitedContractSize: false, blockGasLimit: 100_000_000 },
    local: { url: "http://127.0.0.1:8545" },
    robinhood: {
      url: process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com", chainId: 4663,
      accounts: process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [],
    },
  },
};
