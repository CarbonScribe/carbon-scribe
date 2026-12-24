use crate::storage::{JurisdictionRule, OperationType};
use soroban_sdk::{contractevent, Address, Bytes, BytesN, Env, String};

/// A deterministic hash of a JurisdictionRule used for change detection.
/// Computed by concatenating all rule fields into a canonical byte representation.
pub fn compute_rule_hash(env: &Env, rule: &JurisdictionRule) -> Bytes {
    let mut bytes = Bytes::new(env);

    // Append each field
    append_string(env, &mut bytes, &rule.rule_id);
    append_string(env, &mut bytes, &rule.description);
    append_string(env, &mut bytes, &rule.source_jur);
    append_string(env, &mut bytes, &rule.dest_jur);
    append_string(env, &mut bytes, &rule.host_jur);

    // Append operation discriminant
    let op_discriminant: u32 = match rule.operation {
        OperationType::TRANSFER => 0,
        OperationType::RETIREMENT => 1,
    };
    let op_bytes = Bytes::from_array(env, &op_discriminant.to_be_bytes());
    bytes.append(&op_bytes);

    // Append is_allowed
    let allowed_byte: u8 = if rule.is_allowed { 1 } else { 0 };
    bytes.push_back(allowed_byte);

    // Append priority, so a change that only reorders precedence still
    // produces a different hash and is visible in the RuleUpdated event.
    let priority_bytes = Bytes::from_array(env, &rule.priority.to_be_bytes());
    bytes.append(&priority_bytes);

    // Append required_authority if present — use a marker byte plus clone marker
    if rule.required_authority.is_some() {
        bytes.push_back(1u8);
    } else {
        bytes.push_back(0u8);
    }

    bytes
}

fn append_string(env: &Env, bytes: &mut Bytes, s: &String) {
    let str_bytes = s.to_bytes();
    // Append length prefix
    let len = str_bytes.len() as u32;
    let len_bytes = Bytes::from_array(env, &len.to_be_bytes());
    bytes.append(&len_bytes);
    // Append content
    bytes.append(&str_bytes);
    // Null terminator
    bytes.push_back(0u8);
}

/// Event emitted when contract is successfully initialized
#[contractevent]
pub struct Initialized {
    pub admin: Address,
    pub governance: Address,
    pub carbon_asset_contract: Address,
    pub timestamp: u64,
}

/// Event emitted when an unauthorized or blocked re-initialization is attempted
#[contractevent]
pub struct ReinitializationAttempted {
    pub attempted_by: Address,
    pub timestamp: u64,
}

/// Event emitted when a new regulatory rule is added
#[contractevent]
pub struct RuleAdded {
    pub rule_id: String,
    pub source_jur: String,
    pub dest_jur: String,
    pub host_jur: String,
    pub operation: OperationType,
    pub is_allowed: bool,
    pub required_authority: Option<Address>,
    pub added_by: Address,
    pub timestamp: u64,
}

/// Event emitted when an existing rule is updated
#[contractevent]
pub struct RuleUpdated {
    pub rule_id: String,
    pub old_rule_hash: Bytes,
    pub new_rule_hash: Bytes,
    pub updated_by: Address,
    pub timestamp: u64,
}

/// Event emitted when a rule is deactivated
#[contractevent]
pub struct RuleDeactivated {
    pub rule_id: String,
    pub deactivated_by: Address,
    pub timestamp: u64,
}

/// Emit an Initialized event
pub fn emit_initialized_event(
    env: &Env,
    admin: Address,
    governance: Address,
    carbon_asset_contract: Address,
) {
    Initialized {
        admin,
        governance,
        carbon_asset_contract,
        timestamp: env.ledger().timestamp(),
    }
    .publish(env);
}

/// Emit a ReinitializationAttempted event
pub fn emit_reinitialization_attempted_event(env: &Env, attempted_by: Address) {
    ReinitializationAttempted {
        attempted_by,
        timestamp: env.ledger().timestamp(),
    }
    .publish(env);
}

/// Emit a RuleAdded event
pub fn emit_rule_added_event(
    env: &Env,
    rule_id: String,
    source_jur: String,
    dest_jur: String,
    host_jur: String,
    operation: OperationType,
    is_allowed: bool,
    required_authority: Option<Address>,
    added_by: Address,
) {
    RuleAdded {
        rule_id,
        source_jur,
        dest_jur,
        host_jur,
        operation,
        is_allowed,
        required_authority,
        added_by,
        timestamp: env.ledger().timestamp(),
    }
    .publish(env);
}

/// Emit a RuleUpdated event
pub fn emit_rule_updated_event(
    env: &Env,
    rule_id: String,
    old_rule_hash: Bytes,
    new_rule_hash: Bytes,
    updated_by: Address,
) {
    RuleUpdated {
        rule_id,
        old_rule_hash,
        new_rule_hash,
        updated_by,
        timestamp: env.ledger().timestamp(),
    }
    .publish(env);
}

/// Emit a RuleDeactivated event
pub fn emit_rule_deactivated_event(env: &Env, rule_id: String, deactivated_by: Address) {
    RuleDeactivated {
        rule_id,
        deactivated_by,
        timestamp: env.ledger().timestamp(),
    }
    .publish(env);
}

/// Event emitted when a new pending approval is created (#819).
///
/// Published under the `appr_new` topic with the derived key and every input
/// that went into it, so off-chain monitors can independently recompute the
/// key and detect tampering or unexpected approval requests.
#[contractevent(topics = ["appr_new"])]
pub struct ApprovalCreated {
    pub approval_key: BytesN<32>,
    pub requester: Address,
    pub token_id: u32,
    pub source: Address,
    pub destination: Address,
    pub operation: OperationType,
    pub nonce: u64,
    pub timestamp: u64,
}

/// Emit an ApprovalCreated (`appr_new`) event
#[allow(clippy::too_many_arguments)]
pub fn emit_approval_created_event(
    env: &Env,
    approval_key: BytesN<32>,
    requester: Address,
    token_id: u32,
    source: Address,
    destination: Address,
    operation: OperationType,
    nonce: u64,
) {
    ApprovalCreated {
        approval_key,
        requester,
        token_id,
        source,
        destination,
        operation,
        nonce,
        timestamp: env.ledger().timestamp(),
    }
    .publish(env);
}

/// Event emitted when an address's jurisdiction is set or changed (#926).
///
/// Published under topics `("jur_set", account)` with map payload
/// `{ previous, new, caller, timestamp }` (default `data_format = "map"`).
#[contractevent(topics = ["jur_set"])]
pub struct JurisdictionSet {
    #[topic]
    pub account: Address,
    pub previous: Option<String>,
    pub new: String,
    pub caller: Address,
    pub timestamp: u64,
}

/// Event emitted when an address's jurisdiction is cleared (#926).
///
/// Published under topics `("jur_clr", account)` with map payload
/// `{ previous, caller, timestamp }` (default `data_format = "map"`).
#[contractevent(topics = ["jur_clr"])]
pub struct JurisdictionCleared {
    #[topic]
    pub account: Address,
    pub previous: String,
    pub caller: Address,
    pub timestamp: u64,
}

/// Emit a JurisdictionSet (`jur_set`) event.
pub fn emit_jurisdiction_set_event(
    env: &Env,
    account: Address,
    previous: Option<String>,
    new: String,
    caller: Address,
) {
    JurisdictionSet {
        account,
        previous,
        new,
        caller,
        timestamp: env.ledger().timestamp(),
    }
    .publish(env);
}

/// Emit a JurisdictionCleared (`jur_clr`) event.
pub fn emit_jurisdiction_cleared_event(
    env: &Env,
    account: Address,
    previous: String,
    caller: Address,
) {
    JurisdictionCleared {
        account,
        previous,
        caller,
        timestamp: env.ledger().timestamp(),
    }
    .publish(env);
}
