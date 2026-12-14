//! Transaction executor using revm

use alloy::primitives::{Address, B256, Bytes, U256};
use mirror_db::DbRef;
use revm::context::{BlockEnv, CfgEnv, TxEnv};
use revm::context::journal::{Journal, JournalEntry};
use revm::context_interface::result::{ExecutionResult, ExecResultAndState, Output};
use revm::primitives::hardfork::SpecId;
use revm::state::{AccountInfo, EvmState};
use revm::{Context, ExecuteEvm, InspectEvm, MainBuilder};
use tracing::{debug, warn};

type MirrorContext<'a> = Context<BlockEnv, TxEnv, CfgEnv, DbRef<'a>, Journal<DbRef<'a>, JournalEntry>>;

/// Transaction executor wrapping revm
pub struct TxExecutor;

impl TxExecutor {
    /// Execute a transaction and return the result + state changes
    pub fn execute_tx(
        db: &mut DbRef<'_>,
        tx: &TxEnv,
        block: &BlockEnv,
        chain_id: u64,
    ) -> eyre::Result<(ExecutionResult, EvmState)> {
        let mut ctx: MirrorContext = Context::new(DbRef(db.0), SpecId::PRAGUE);
        ctx.block = block.clone();
        ctx.tx = tx.clone();
        ctx.cfg.chain_id = chain_id;

        let mut evm = ctx.build_mainnet();
        let result = evm.transact(tx.clone())
            .map_err(|e| eyre::eyre!("EVM execution error: {:?}", e))?;

        Ok((result.result, result.state))
    }

    /// Execute a transaction with nonce and balance checks disabled.
    pub fn execute_tx_relaxed(
        db: &mut DbRef<'_>,
        tx: &TxEnv,
        block: &BlockEnv,
        chain_id: u64,
    ) -> eyre::Result<(ExecutionResult, EvmState)> {
        let mut ctx: MirrorContext = Context::new(DbRef(db.0), SpecId::PRAGUE);
        ctx.block = block.clone();
        ctx.tx = tx.clone();
        ctx.cfg.chain_id = chain_id;
        ctx.cfg.disable_nonce_check = true;
        ctx.cfg.disable_balance_check = true;

        let mut evm = ctx.build_mainnet();
        let result = evm.transact(tx.clone())
            .map_err(|e| eyre::eyre!("EVM relaxed execution error: {:?}", e))?;

        Ok((result.result, result.state))
    }

    /// Execute a call (eth_call) without modifying state
    pub fn execute_call(
        db: &mut DbRef<'_>,
        tx: &TxEnv,
        block: &BlockEnv,
        chain_id: u64,
    ) -> eyre::Result<Bytes> {
        let mut ctx: MirrorContext = Context::new(DbRef(db.0), SpecId::PRAGUE);
        ctx.block = block.clone();
        ctx.tx = tx.clone();
        ctx.cfg.chain_id = chain_id;
        ctx.cfg.disable_balance_check = true;
        ctx.cfg.disable_nonce_check = true;
        ctx.cfg.disable_base_fee = true;

        let mut evm = ctx.build_mainnet();
        let result = evm.transact(tx.clone())
            .map_err(|e| eyre::eyre!("EVM call error: {:?}", e))?;

        match result.result {
            ExecutionResult::Success { output, .. } => {
                match output {
                    Output::Call(bytes) => Ok(bytes),
                    Output::Create(bytes, _) => Ok(bytes),
                }
            }
            ExecutionResult::Revert { output, .. } => {
                Ok(output)
            }
            ExecutionResult::Halt { reason, .. } => {
                Err(eyre::eyre!("EVM halted: {:?}", reason))
            }
        }
    }

    /// Replay a transaction with call tracing (for debug_traceTransaction).
    /// Uses relaxed validation since the tx has already been applied to state.
    pub fn trace_tx(
        db: &mut DbRef<'_>,
        tx: &TxEnv,
        block: &BlockEnv,
        chain_id: u64,
    ) -> eyre::Result<Vec<crate::tracer::InternalCall>> {
        let mut ctx: MirrorContext = Context::new(DbRef(db.0), SpecId::PRAGUE);
        ctx.block = block.clone();
        ctx.tx = tx.clone();
        ctx.cfg.chain_id = chain_id;
        ctx.cfg.disable_nonce_check = true;
        ctx.cfg.disable_balance_check = true;

        let tracer = crate::tracer::CallTracer::new();
        let mut evm = ctx.build_mainnet_with_inspector(tracer);
        let _result = evm.inspect_tx(tx.clone())
            .map_err(|e| eyre::eyre!("EVM trace error: {:?}", e))?;

        let traces = std::mem::take(&mut evm.inspector.calls);
        Ok(traces)
    }

    /// Estimate gas for a transaction
    pub fn estimate_gas(
        db: &mut DbRef<'_>,
        tx: &TxEnv,
        block: &BlockEnv,
        chain_id: u64,
    ) -> eyre::Result<u64> {
        let mut ctx: MirrorContext = Context::new(DbRef(db.0), SpecId::PRAGUE);
        ctx.block = block.clone();
        ctx.tx = tx.clone();
        ctx.cfg.chain_id = chain_id;
        ctx.cfg.disable_balance_check = true;
        ctx.cfg.disable_nonce_check = true;
        ctx.cfg.disable_base_fee = true;

        let mut evm = ctx.build_mainnet();
        let result = evm.transact(tx.clone())
            .map_err(|e| eyre::eyre!("Gas estimation error: {:?}", e))?;

        let gas_used = result.result.tx_gas_used();
        // Add 20% buffer
        Ok(gas_used + gas_used / 5)
    }
}
