FROM rust:1.98-bookworm AS builder

RUN apt-get update && apt-get install -y pkg-config libssl-dev clang libclang-dev && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY Cargo.toml Cargo.toml
COPY crates/ crates/

RUN cargo build --release --bin mirror-node

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y ca-certificates libssl3 curl && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/target/release/mirror-node /usr/local/bin/mirror-node
ENTRYPOINT ["mirror-node"]
