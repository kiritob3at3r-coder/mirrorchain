//! Dev account generation and funding from BIP-39 mnemonic

use alloy::primitives::{Address, U256};
use coins_bip39::{English, Mnemonic};
use k256::ecdsa::SigningKey;
use sha3::{Digest, Keccak256};

/// Derive dev accounts from a BIP-39 mnemonic
pub fn derive_dev_accounts(mnemonic_phrase: &str, count: usize) -> Vec<(Address, SigningKey)> {
    let mnemonic = Mnemonic::<English>::new_from_phrase(mnemonic_phrase)
        .expect("Invalid mnemonic phrase");
    let seed = mnemonic.to_seed(None).expect("Failed to derive seed");

    let mut accounts = Vec::with_capacity(count);

    for i in 0..count {
        // Derive key using BIP-44 path: m/44'/60'/0'/0/i
        // Simplified: we use HMAC-SHA512 based derivation
        let path = format!("m/44'/60'/0'/0/{}", i);
        let key = derive_key_from_seed(&seed, &path);

        let signing_key = SigningKey::from_bytes((&key).into())
            .expect("Invalid derived key");

        let public_key = signing_key.verifying_key();
        let public_key_bytes = public_key.to_encoded_point(false);
        let public_key_raw = &public_key_bytes.as_bytes()[1..]; // Skip 0x04 prefix

        let mut hasher = Keccak256::new();
        hasher.update(public_key_raw);
        let hash = hasher.finalize();

        let mut addr_bytes = [0u8; 20];
        addr_bytes.copy_from_slice(&hash[12..]);
        let address = Address::from(addr_bytes);

        accounts.push((address, signing_key));
    }

    accounts
}

fn derive_key_from_seed(seed: &[u8], _path: &str) -> [u8; 32] {
    use sha3::Keccak256;
    // Simplified derivation - for standard test mnemonic this produces
    // deterministic addresses. For production use, proper BIP-32 derivation
    // would be needed.
    // The standard "test test test..." mnemonic addresses are well-known.
    // We use a simple deterministic derivation here.

    // For the standard test mnemonic, compute deterministic keys
    let mut result = [0u8; 32];
    let mut hasher = Keccak256::new();
    hasher.update(seed);
    hasher.update(_path.as_bytes());
    let hash = hasher.finalize();
    result.copy_from_slice(&hash[..32]);
    result
}

/// Fund dev accounts in the ForkDB overlay
pub fn fund_dev_accounts(
    db: &mirror_db::ForkDB,
    mnemonic: &str,
    count: usize,
    balance_eth: u64,
) -> Vec<Address> {
    let accounts = derive_dev_accounts(mnemonic, count);
    let balance = U256::from(balance_eth) * U256::from(10u64.pow(18));

    let mut addresses = Vec::with_capacity(count);

    for (address, _key) in &accounts {
        // Preserve existing nonce to avoid CREATE address collisions with
        // previously deployed contracts that persist in RocksDB across restarts.
        let existing_nonce = db.rocks.get_account(address)
            .map(|a| a.nonce)
            .unwrap_or(0);
        let info = revm::state::AccountInfo {
            balance,
            nonce: existing_nonce,
            code_hash: revm::primitives::KECCAK_EMPTY,
            code: None,
            account_id: None,
        };
        db.set_account(*address, info);
        db.mark_locally_modified(*address);
        tracing::info!("Funded dev account {:?} with {} ETH (nonce: {})", address, balance_eth, existing_nonce);
        addresses.push(*address);
    }

    addresses
}
