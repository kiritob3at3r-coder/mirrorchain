# Set up MirrorChain locally

See [architecture](ARCHITECTURE.md). The Compose stack contains the Rust node, MongoDB, the indexer, and the explorer.

## Prerequisites
- Docker Engine or Docker Desktop with Compose.
- A local or test-chain RPC you control. If configuring a fork block, pick one with state accessible via that RPC.
- For native node checks rather than containers, install Rust and Cargo.

## Run the development stack
From the repository root:
```sh
cp .env.example .env
```
Fill in `UPSTREAM_RPC` and set the chain-ID mode and local ports for your test network. Review the compose file's port bindings and development account/faucet settings. Use a fresh project name so its volumes don't collide with an earlier deployment:
```sh
docker compose -p mirrorchain-dev config --services
docker compose -p mirrorchain-dev up --build
docker compose -p mirrorchain-dev ps
```
Open the published explorer port shown by `ps`. The first run creates new volumes; don't import old state. Stop the stack with `docker compose -p mirrorchain-dev down`; that does not remove volumes.

## Native checks and deployment
From `node`, run `cargo test --locked --workspace` for the node workspace. The indexer and explorer can be installed with `npm ci` in their own directories. The explorer uses `npm run dev`, or `npm run build` followed by `npm start`. This is a devnet: do not expose MongoDB, admin methods, development accounts, or faucet controls on the public internet.
