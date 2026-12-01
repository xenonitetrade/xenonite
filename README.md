# XENONITE

Private perps on Robinhood Chain. Everyone sees the trade; nobody sees your margin.

Balances live as notes in one shielded USDG pool. Every order is a zero-knowledge proof (Noir, UltraHonk via
Aztec's Barretenberg) built in the trader's browser, sent on chain by a relay, and checked by a Solidity verifier
before the pool inserts new notes. A block explorer sees the market, side, size and entry of a trade; margin, stop,
target, owner and which note paid stay inside the proof.

Site: https://xenonite.trade · X: https://x.com/xenonitetrade

> Early software. Not audited. At launch deposits are capped at 500 USDG each and 25,000 USDG for the whole pool.

## What is in here

| Path | What it is |
|---|---|
| `circuits/` | Ten Noir circuits plus a shared library (`lib`) |
| `contracts/` | Solidity: the pool, products, verifiers, governance (Hardhat) |
| `sdk/` | JS client: Poseidon2 field helpers, Merkle tree, Grumpkin encryption, witness builders, prover |
| `server/` | One Node process: indexer, relay, dark-RFQ quoter, keeper, static site |
| `web/` | Landing page, trading terminal, docs, stats (no framework) |
| `scripts/` | Local dev stack, mainnet deploy, verifier generation, browser bundle |
| `test/` | End-to-end test of every product with real proofs on a local chain |

### Circuits

| Circuit | Product | Proves |
|---|---|---|
| `withdraw` | Perps, Swap | Leave to any address, merge notes, or pay a swap intent |
| `open` | Perps, RFQ | Hidden margin from 1x to 10x, encrypted to the keeper's key |
| `close` | Perps | Owner close, stop, take profit or liquidation |
| `cross` | Cross margin | Shared hidden collateral for up to four legs |
| `cross_liq` | Cross margin | Keeper liquidation under 5% equity |
| `option_buy` | Options | Pay the premium, own the option under a hidden tag |
| `option_settle` | Options | Payout at expiry, only to the owner |
| `credit` | Credit | Repay a loan from notes, release ETH anywhere |
| `ballot` | Govern | One secret vote per staked key |
| `standing` | Showdown | Combined PnL of up to four closed trades (Edge Cards) |

### Contracts

`Pool` (shielded USDG pool and house book), `Perps`, `Cross`, `Options`, `Credit`, `Swap`, `EdgeCard`, `Ballot`,
`Markets` (Chainlink feeds), `Multisig` (the Council), one generated verifier per circuit, and shared libraries
(`Tree`, `Poseidon`, `LibPoseidon2Yul`). Every module is a UUPS proxy owned by an OpenZeppelin `TimelockController`
(48 hours on mainnet) that the Council multisig drives.

## How an order works

1. **Browser.** One wallet signature derives the spend key (`sk = keccak(signature) mod p`). The client picks notes,
   builds the witness and proves in a web worker. Notes are `H(amount, H(pk, salt))` leaves in a depth-20 tree.
2. **Relay.** Simulates the transaction, then sends it and pays gas. The proof binds every field, so the relay can
   delay an order but cannot change it; the same proof can be sent from any wallet.
3. **Verifier and pool.** Check the root, the nullifiers, the Chainlink price and the proof, then insert new notes.
4. **Keeper.** The `open` circuit encrypts margin and stop to the keeper's Grumpkin key and proves it did, so stops and
   liquidations run on time. Every payout note is locked to the owner's key: the keeper cannot move funds.

## Trust model

- **Private from:** the chain, block explorers, other traders, the relay.
- **Not private from:** the keeper, which can read margin and stops of open positions.
- **Liveness:** the relay and keeper. If the relay is down, any wallet can submit the proof.
- **Notes live in the browser.** The terminal has an encrypted Back up / Restore (AES-GCM, key derived from the
  spend key) so a cleared browser does not lose a balance.
- **Upgrades:** only through the Council multisig and the timelock.

## Run it locally

Requirements: Node 22+, Docker (only to recompile circuits).

```sh
npm install
(cd contracts && npm install && npx hardhat compile)

# terminal 1: a local chain
cd contracts && npx hardhat --config hardhat.config.cjs node --port 8545

# terminal 2: deploy everything with mocks, then start the node on :7100
node scripts/dev.mjs
set -a && . data/dev.env && set +a && node server/main.mjs
```

Open http://127.0.0.1:7100. `data/dev.env` holds Hardhat's public test keys only.

### Tests

```sh
npm test   # needs the local chain on :8545
```

Deploys the whole system, then runs every product with real UltraHonk proofs: deposit, perps open and close,
dark RFQ, an Edge Card, cross margin with a keeper liquidation, options buy and settle, credit, swap, a secret
ballot, the launch cap, and an upgrade through Council, timelock and UUPS. `test/keeper-live.mjs` checks the
running keeper on the dev stack: it settles expired options and liquidates cross accounts on its own.

### Recompiling circuits and verifiers

```sh
docker build -t xenonite-nargo tools
npm run verifiers      # nargo compile + one Solidity verifier per circuit
npm run bundle         # browser prover into web/zk
```

## Deploying

`scripts/deploy-mainnet.mjs` deploys to Robinhood Chain with the deployer's own key. Without `CONFIRM=1` it only
prints the plan and balances. It needs the Council addresses, the keeper public key, the RFQ quoter address and the
token address for the ballot.

## License

MIT, see [LICENSE](LICENSE). `contracts/contracts/lib/LibPoseidon2Yul.sol` keeps its own license
(`LICENSE-poseidon2-evm` next to it).
