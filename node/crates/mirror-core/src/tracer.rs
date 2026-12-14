//! Call tracer inspector for capturing internal transactions during EVM execution.

use alloy::primitives::{Address, U256};
use revm::Inspector;
use revm::interpreter::{CallInputs, CallOutcome, CreateInputs, CreateOutcome};
use serde::{Deserialize, Serialize};

/// A single internal call/create captured during execution.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InternalCall {
    pub call_type: String,
    pub from: Address,
    pub to: Address,
    pub value: U256,
    pub gas: u64,
    pub gas_used: u64,
    pub input: Vec<u8>,
    pub output: Vec<u8>,
    pub error: Option<String>,
    pub depth: usize,
    pub trace_index: usize,
}

/// Pending call frame on the stack (not yet finished).
struct PendingCall {
    call_type: String,
    from: Address,
    to: Address,
    value: U256,
    gas: u64,
    input: Vec<u8>,
    depth: usize,
}

/// Inspector that captures CALL/CREATE/SELFDESTRUCT operations.
pub struct CallTracer {
    pub calls: Vec<InternalCall>,
    call_stack: Vec<PendingCall>,
    trace_counter: usize,
}

impl CallTracer {
    pub fn new() -> Self {
        Self {
            calls: Vec::new(),
            call_stack: Vec::new(),
            trace_counter: 0,
        }
    }
}

impl<CTX> Inspector<CTX> for CallTracer {
    fn call(&mut self, _context: &mut CTX, inputs: &mut CallInputs) -> Option<CallOutcome> {
        let call_type = match inputs.scheme {
            revm::interpreter::CallScheme::Call => "CALL",
            revm::interpreter::CallScheme::CallCode => "CALLCODE",
            revm::interpreter::CallScheme::DelegateCall => "DELEGATECALL",
            revm::interpreter::CallScheme::StaticCall => "STATICCALL",
        };

        let input_bytes = match &inputs.input {
            revm::interpreter::CallInput::Bytes(b) => b.to_vec(),
            _ => vec![],
        };

        self.call_stack.push(PendingCall {
            call_type: call_type.to_string(),
            from: inputs.caller,
            to: inputs.target_address,
            value: inputs.value.get(),
            gas: inputs.gas_limit,
            input: input_bytes,
            depth: self.call_stack.len(),
        });
        None
    }

    fn call_end(&mut self, _context: &mut CTX, _inputs: &CallInputs, outcome: &mut CallOutcome) {
        if let Some(pending) = self.call_stack.pop() {
            let result = &outcome.result;
            let error = if result.is_ok() {
                None
            } else if result.is_revert() {
                Some("revert".to_string())
            } else {
                Some(format!("{:?}", result.result))
            };
            let output = result.output.to_vec();

            self.calls.push(InternalCall {
                call_type: pending.call_type,
                from: pending.from,
                to: pending.to,
                value: pending.value,
                gas: pending.gas,
                gas_used: pending.gas.saturating_sub(result.gas.remaining()),
                input: pending.input,
                output,
                error,
                depth: pending.depth,
                trace_index: self.trace_counter,
            });
            self.trace_counter += 1;
        }
    }

    fn create(&mut self, _context: &mut CTX, inputs: &mut CreateInputs) -> Option<CreateOutcome> {
        let call_type = match inputs.scheme() {
            revm::interpreter::CreateScheme::Create => "CREATE",
            revm::interpreter::CreateScheme::Create2 { .. } => "CREATE2",
            revm::interpreter::CreateScheme::Custom { .. } => "CREATE",
        };

        self.call_stack.push(PendingCall {
            call_type: call_type.to_string(),
            from: inputs.caller(),
            to: Address::ZERO,
            value: inputs.value(),
            gas: inputs.gas_limit(),
            input: inputs.init_code().to_vec(),
            depth: self.call_stack.len(),
        });
        None
    }

    fn create_end(
        &mut self,
        _context: &mut CTX,
        _inputs: &CreateInputs,
        outcome: &mut CreateOutcome,
    ) {
        if let Some(mut pending) = self.call_stack.pop() {
            if let Some(addr) = outcome.address {
                pending.to = addr;
            }

            let result = &outcome.result;
            let error = if result.is_ok() {
                None
            } else if result.is_revert() {
                Some("revert".to_string())
            } else {
                Some(format!("{:?}", result.result))
            };
            let output = result.output.to_vec();

            self.calls.push(InternalCall {
                call_type: pending.call_type,
                from: pending.from,
                to: pending.to,
                value: pending.value,
                gas: pending.gas,
                gas_used: pending.gas.saturating_sub(result.gas.remaining()),
                input: pending.input,
                output,
                error,
                depth: pending.depth,
                trace_index: self.trace_counter,
            });
            self.trace_counter += 1;
        }
    }

    fn selfdestruct(&mut self, contract: Address, target: Address, value: U256) {
        self.calls.push(InternalCall {
            call_type: "SELFDESTRUCT".to_string(),
            from: contract,
            to: target,
            value,
            gas: 0,
            gas_used: 0,
            input: vec![],
            output: vec![],
            error: None,
            depth: self.call_stack.len(),
            trace_index: self.trace_counter,
        });
        self.trace_counter += 1;
    }
}
