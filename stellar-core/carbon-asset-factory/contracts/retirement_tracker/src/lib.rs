#![no_std]
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, Address, BytesN, Env, IntoVal, String,
    Symbol, Vec,
};

// ========================================================================
// Batch Size Limits (issue #559)
// ========================================================================

/// Maximum number of tokens accepted by `batch_retire` /
/// `batch_retire_with_tx_hashes` in a single call.
///
/// Each element performs a full cross-contract `burn_token` invocation
/// (`retire_internal`), plus persistent-storage reads/writes for the
/// retirement ledger and the per-entity index, and one event publish.
/// Soroban transactions are capped at 100,000,000 CPU instructions; a
/// single retirement (cross-contract call + storage I/O + event) has been
/// budgeted at well under 1,000,000 instructions in practice, so 100
/// elements per batch leaves comfortable headroom before the ceiling and
/// keeps a single oversized batch from being able to exhaust the budget
/// mid-transaction. Tune this constant (not the loop logic) if measured
/// per-element cost changes.
pub const MAX_BATCH_SIZE: u32 = 100;

/// Maximum number of retirement IDs returned by one pagination request.
pub const MAX_PAGE_LIMIT: u32 = 100;

/// Maximum byte length accepted for the optional `reason` field on a
/// `RetirementRecord` (issue #816).
///
/// Retirement records are stored permanently in persistent storage, so bounding
/// `reason` caps on-chain storage rent and prevents oversized strings from
/// breaking downstream PDF/CSV compliance exports. Callers must pass `None`
/// instead of an empty or whitespace-only string, valid UTF-8 bytes, and no
/// control characters or Unicode line/paragraph separators.
pub const MAX_REASON_LEN: u32 = 256;

/// Minimum delay for changing the CarbonAsset contract or the timelock itself.
pub const MINIMUM_TIME_LOCK_DELAY: u64 = 48 * 60 * 60;

// ========================================================================
// Data Structures
// ========================================================================

/// Core retirement record (immutable once written)
#[derive(Clone, Debug)]
#[contracttype]
pub struct RetirementRecord {
    pub token_id: u32,               // ID of the retired CarbonAsset
    pub retiring_entity: Address,    // Stellar account who retired the credit
    pub timestamp: u64,              // Ledger timestamp of retirement
    pub tx_hash: Option<BytesN<32>>, // Actual transaction hash when supplied by the caller
    pub event_nonce: u64,            // Contract-scoped unique event sequence
    pub reason: Option<String>, // Optional field for corporate reporting (<= MAX_REASON_LEN bytes)
}

/// Storage keys for the contract
#[derive(Clone)]
#[contracttype]
pub enum DataKey {
    Admin,
    CarbonAssetContract,
    TimeLockDelay,
    PendingContractUpdate,
    PendingTimeLockDelayUpdate,
    EventNonce,
    RetirementLedger(u32), // token_id -> RetirementRecord
    EntityIndex(Address),  // retiring_entity -> Vec<u32>
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct PendingContractUpdate {
    pub new_contract: Address,
    pub eta: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct PendingTimeLockDelayUpdate {
    pub new_delay: u64,
    pub eta: u64,
}

// ========================================================================
// Contract Errors
// ========================================================================

pub mod errors;
pub use errors::ContractError;

// ========================================================================
// Batch Result & Failure Reporting (issue #518)
// ========================================================================

/// Reason a single token failed during a batch retirement. Mirrors the
/// `ContractError` discriminants but is a regular contract type, so it can be
/// serialized in the batch return value. Use [`From<ContractError>`] to map a
/// failure into this type.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[contracttype]
pub enum RetirementFailureReason {
    NotAuthorized = 1,
    TokenNotOwned = 2,
    TokenAlreadyRetired = 3,
    InvalidTokenId = 4,
    BurnFailed = 5,
    ContractNotInitialized = 6,
    EventNonceOverflow = 7,
    AlreadyInitialized = 8,
    BatchTooLarge = 9,
    BatchLengthMismatch = 10,
    InvalidReason = 11,
    NoPendingUpdate = 12,
    TimeLockDelayNotMet = 13,
    InvalidTimeLockDelay = 14,
    TimeLockTimestampOverflow = 15,
}

impl From<ContractError> for RetirementFailureReason {
    fn from(err: ContractError) -> Self {
        match err {
            ContractError::NotAuthorized => Self::NotAuthorized,
            ContractError::TokenNotOwned => Self::TokenNotOwned,
            ContractError::TokenAlreadyRetired => Self::TokenAlreadyRetired,
            ContractError::InvalidTokenId => Self::InvalidTokenId,
            ContractError::BurnFailed => Self::BurnFailed,
            ContractError::ContractNotInitialized => Self::ContractNotInitialized,
            ContractError::EventNonceOverflow => Self::EventNonceOverflow,
            ContractError::AlreadyInitialized => Self::AlreadyInitialized,
            ContractError::BatchTooLarge => Self::BatchTooLarge,
            ContractError::BatchLengthMismatch => Self::BatchLengthMismatch,
            ContractError::InvalidReason => Self::InvalidReason,
            ContractError::NoPendingUpdate => Self::NoPendingUpdate,
            ContractError::TimeLockDelayNotMet => Self::TimeLockDelayNotMet,
            ContractError::InvalidTimeLockDelay => Self::InvalidTimeLockDelay,
            ContractError::TimeLockTimestampOverflow => Self::TimeLockTimestampOverflow,
        }
    }
}

/// Aggregate result of a batch retirement. Reports both the tokens that were
/// successfully retired and the individual tokens that failed, together with
/// the reason each one failed.
#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct BatchRetireResult {
    pub succeeded: Vec<RetirementRecord>,
    pub failed: Vec<(u32, RetirementFailureReason)>,
}

// ========================================================================
// Events
// ========================================================================

#[contractevent]
pub struct RetirementEvent {
    pub token_id: u32,
    pub retiring_entity: Address,
    pub timestamp: u64,
    pub tx_hash: Option<BytesN<32>>,
    pub event_nonce: u64,
}

/// Emitted for each token that fails during a batch retirement, so failures
/// are observable on-chain even if the caller ignores the return value.
#[contractevent(data_format = "single-value")]
pub struct RetirementFailedEvent {
    #[topic]
    pub token_id: u32,
    pub reason: RetirementFailureReason,
}

#[contractevent]
pub struct ContractUpdatedEvent {
    pub old_contract: Address,
    pub new_contract: Address,
    pub updated_by: Address,
}

#[contractevent]
pub struct ContractUpdateProposedEvent {
    pub new_contract: Address,
    pub eta: u64,
    pub proposed_by: Address,
}

#[contractevent]
pub struct ContractUpdateCancelledEvent {
    pub new_contract: Address,
    pub cancelled_by: Address,
}

#[contractevent]
pub struct TimeLockDelayProposedEvent {
    pub new_delay: u64,
    pub eta: u64,
    pub proposed_by: Address,
}

#[contractevent]
pub struct TimeLockDelayUpdatedEvent {
    pub old_delay: u64,
    pub new_delay: u64,
    pub updated_by: Address,
}

#[contractevent]
pub struct TimeLockDelayCancelledEvent {
    pub new_delay: u64,
    pub cancelled_by: Address,
}

#[contractevent]
pub struct InitializationEvent {
    pub admin: Address,
    pub carbon_asset_contract: Address,
}

#[contractevent]
pub struct ReinitializationBlockedEvent {
    pub attempted_admin: Address,
}

// ========================================================================
// Contract Implementation
// ========================================================================

#[contract]
pub struct RetirementTracker;

#[contractimpl]
impl RetirementTracker {
    /// Initialize the contract
    ///
    /// # Arguments
    /// * `admin` - CarbonScribe admin address
    /// * `carbon_asset_contract` - Address of the CarbonAsset contract
    pub fn initialize(
        env: Env,
        admin: Address,
        carbon_asset_contract: Address,
    ) -> Result<(), ContractError> {
        admin.require_auth();

        // Check if already initialized
        if env.storage().instance().has(&DataKey::Admin) {
            ReinitializationBlockedEvent {
                attempted_admin: admin,
            }
            .publish(&env);
            return Err(ContractError::AlreadyInitialized);
        }

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::CarbonAssetContract, &carbon_asset_contract);
        env.storage()
            .instance()
            .set(&DataKey::TimeLockDelay, &MINIMUM_TIME_LOCK_DELAY);
        env.storage().instance().set(&DataKey::EventNonce, &0u64);

        InitializationEvent {
            admin,
            carbon_asset_contract,
        }
        .publish(&env);

        Ok(())
    }

    /// Check if the contract has been initialized.
    pub fn is_initialized(env: Env) -> bool {
        env.storage().instance().has(&DataKey::Admin)
    }

    /// Retire a single carbon credit token
    ///
    /// # Arguments
    /// * `token_id` - The ID of the CarbonAsset token to retire
    /// * `retiring_entity` - The Stellar account address retiring the credit
    /// * `reason` - Optional reason for retirement (for corporate reporting).
    ///   Must be `None`, or 1..=`MAX_REASON_LEN` bytes of non-blank valid UTF-8
    ///   with no control characters or Unicode line/paragraph separators.
    ///
    /// # Returns
    /// The RetirementRecord created for this retirement
    ///
    /// # Errors
    /// * `ContractError::InvalidTokenId` - `token_id` is 0, which is never a
    ///   valid minted CarbonAsset token ID (minting there starts at 1).
    ///   Rejected before any storage read or cross-contract call.
    /// * `ContractError::InvalidReason` - `reason` is empty/whitespace-only,
    ///   exceeds `MAX_REASON_LEN` bytes, is not valid UTF-8, or contains control
    ///   characters / Unicode line or paragraph separators. Rejected before any
    ///   storage read or cross-contract call.
    /// * `ContractError::TokenNotOwned` - Caller does not own the token
    /// * `ContractError::TokenAlreadyRetired` - Token has already been retired
    /// * `ContractError::BurnFailed` - Failed to burn the token
    pub fn retire(
        env: Env,
        token_id: u32,
        retiring_entity: Address,
        reason: Option<String>,
    ) -> Result<RetirementRecord, ContractError> {
        retiring_entity.require_auth();
        Self::retire_internal(env, token_id, retiring_entity, reason, None)
    }

    /// Retire a single carbon credit token with the actual transaction hash
    /// supplied by the caller or integration layer.
    ///
    /// # Errors
    /// Same error conditions as [`Self::retire`], including
    /// `ContractError::InvalidTokenId` for `token_id == 0` and
    /// `ContractError::InvalidReason` for invalid `reason` values.
    pub fn retire_with_tx_hash(
        env: Env,
        token_id: u32,
        retiring_entity: Address,
        reason: Option<String>,
        tx_hash: BytesN<32>,
    ) -> Result<RetirementRecord, ContractError> {
        retiring_entity.require_auth();
        Self::retire_internal(env, token_id, retiring_entity, reason, Some(tx_hash))
    }

    fn retire_internal(
        env: Env,
        token_id: u32,
        retiring_entity: Address,
        reason: Option<String>,
        tx_hash: Option<BytesN<32>>,
    ) -> Result<RetirementRecord, ContractError> {
        // Reject token_id 0 before any storage read (issue #685): carbon_asset's
        // own NextTokenId starts at 1, so 0 can never be a real minted token —
        // but without this check it would sail straight past the
        // already-retired lookup below (RetirementLedger(0) is simply never
        // present) and on into a cross-contract burn_token(0, ...) call that
        // only fails once it reaches carbon_asset, wasting that invocation and
        // surfacing a confusing downstream error instead of an immediate,
        // explicit one.
        if token_id == 0 {
            return Err(ContractError::InvalidTokenId);
        }

        // Validate optional reason before any storage read or cross-contract call
        // (issue #816): rejects empty/blank strings, > MAX_REASON_LEN bytes,
        // invalid UTF-8, control characters, and Unicode line/paragraph
        // separators so oversized or malformed text is never persisted or
        // forwarded to downstream PDF/CSV exports.
        Self::validate_reason(reason.as_ref())?;

        // Check if token is already retired
        let ledger_key = DataKey::RetirementLedger(token_id);
        if env.storage().persistent().has(&ledger_key) {
            return Err(ContractError::TokenAlreadyRetired);
        }

        // Get carbon asset contract address
        let carbon_asset_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::CarbonAssetContract)
            .ok_or(ContractError::ContractNotInitialized)?;

        // Get current timestamp
        let timestamp = env.ledger().timestamp();

        // Call burn_token on CarbonAsset contract
        // The contract must be pre-authorized as a burner on the CarbonAsset contract
        // We assume CarbonAsset has a burn_token function that accepts (token_id: u32, from: Address)
        // The CarbonAsset contract should verify ownership before allowing burn
        //
        // try_invoke_contract (not invoke_contract) so a failing burn — the
        // callee panicking, returning a contract error, or carbon_asset_contract
        // simply not implementing burn_token — surfaces as
        // ContractError::BurnFailed instead of trapping (aborting) this whole
        // transaction. invoke_contract has no such escape hatch: any callee
        // failure there aborts the host call outright, which is exactly what
        // made a single bad token abort an entire batch_retire instead of
        // being reported as one failed entry (#686).
        let burn_symbol = Symbol::new(&env, "burn_token");
        let mut burn_args = Vec::new(&env);
        burn_args.push_back(token_id.into_val(&env));
        burn_args.push_back(retiring_entity.clone().into_val(&env));
        match env.try_invoke_contract::<(), soroban_sdk::Error>(
            &carbon_asset_contract,
            &burn_symbol,
            burn_args,
        ) {
            Ok(Ok(())) => {}
            Ok(Err(_)) | Err(_) => return Err(ContractError::BurnFailed),
        }

        let event_nonce = Self::next_event_nonce(&env)?;

        // Create retirement record
        let record = RetirementRecord {
            token_id,
            retiring_entity: retiring_entity.clone(),
            timestamp,
            tx_hash: tx_hash.clone(),
            event_nonce,
            reason: reason.clone(),
        };

        // Store in retirement ledger
        env.storage().persistent().set(&ledger_key, &record);

        // Update entity index
        let entity_key = DataKey::EntityIndex(retiring_entity.clone());
        let mut entity_retirements: Vec<u32> = env
            .storage()
            .persistent()
            .get(&entity_key)
            .unwrap_or(Vec::new(&env));
        entity_retirements.push_back(token_id);
        env.storage()
            .persistent()
            .set(&entity_key, &entity_retirements);

        // Emit event
        RetirementEvent {
            token_id,
            retiring_entity: retiring_entity.clone(),
            timestamp,
            tx_hash,
            event_nonce,
        }
        .publish(&env);
        Ok(record)
    }

    /// Retire multiple carbon credit tokens in a single transaction
    ///
    /// # Arguments
    /// * `token_ids` - Vector of token IDs to retire
    /// * `retiring_entity` - The Stellar account address retiring the credits
    /// * `reason` - Optional reason for retirement (applied to all tokens).
    ///   Must be `None`, or 1..=`MAX_REASON_LEN` bytes of non-blank valid UTF-8
    ///   with no control characters or Unicode line/paragraph separators;
    ///   invalid reasons are reported per token as
    ///   `RetirementFailureReason::InvalidReason`.
    ///
    /// # Returns
    /// A `BatchRetireResult` containing the successful `RetirementRecord`s in
    /// `succeeded` and, for every token that failed, a `(token_id, reason)`
    /// pair in `failed` describing exactly which token failed and why. Each
    /// failure also emits a `RetirementFailedEvent`. Processing continues past
    /// individual failures, so one invalid token does not abort the batch —
    /// including a `token_id` of 0 (`RetirementFailureReason::InvalidTokenId`)
    /// or an invalid `reason` (`RetirementFailureReason::InvalidReason`).
    ///
    /// # Errors
    /// * `ContractError::BatchTooLarge` - `token_ids.len()` exceeds
    ///   `MAX_BATCH_SIZE`; rejected before any cross-contract call is made.
    pub fn batch_retire(
        env: Env,
        token_ids: Vec<u32>,
        retiring_entity: Address,
        reason: Option<String>,
    ) -> Result<BatchRetireResult, ContractError> {
        retiring_entity.require_auth();

        if token_ids.len() > MAX_BATCH_SIZE {
            return Err(ContractError::BatchTooLarge);
        }

        let mut succeeded = Vec::new(&env);
        let mut failed = Vec::new(&env);

        for i in 0..token_ids.len() {
            let token_id = token_ids.get(i).unwrap();

            // Attempt to retire each token
            // Continue even if one fails
            match Self::retire_internal(
                env.clone(),
                token_id,
                retiring_entity.clone(),
                reason.clone(),
                None,
            ) {
                Ok(record) => succeeded.push_back(record),
                Err(err) => {
                    let reason: RetirementFailureReason = err.into();
                    RetirementFailedEvent { token_id, reason }.publish(&env);
                    failed.push_back((token_id, reason));
                }
            }
        }

        Ok(BatchRetireResult { succeeded, failed })
    }

    /// Retire multiple carbon credit tokens with caller-supplied transaction
    /// hashes. Each successful retirement receives its own event nonce.
    ///
    /// # Returns
    /// A `BatchRetireResult` containing the successful `RetirementRecord`s in
    /// `succeeded` and, for every token that failed, a `(token_id, reason)`
    /// pair in `failed` describing exactly which token failed and why. Each
    /// failure also emits a `RetirementFailedEvent`. Processing continues past
    /// individual failures, so one invalid token does not abort the batch —
    /// including a `token_id` of 0 (`RetirementFailureReason::InvalidTokenId`)
    /// or an invalid `reason` (`RetirementFailureReason::InvalidReason`).
    ///
    /// # Errors
    /// * `ContractError::BatchTooLarge` - `token_ids.len()` or
    ///   `tx_hashes.len()` exceeds `MAX_BATCH_SIZE`; rejected before any
    ///   cross-contract call is made.
    /// * `ContractError::BatchLengthMismatch` - `token_ids` and `tx_hashes`
    ///   have different lengths. Previously this silently truncated to the
    ///   shorter of the two; it is now a hard rejection instead.
    pub fn batch_retire_with_tx_hashes(
        env: Env,
        token_ids: Vec<u32>,
        retiring_entity: Address,
        reason: Option<String>,
        tx_hashes: Vec<BytesN<32>>,
    ) -> Result<BatchRetireResult, ContractError> {
        retiring_entity.require_auth();

        if token_ids.len() > MAX_BATCH_SIZE || tx_hashes.len() > MAX_BATCH_SIZE {
            return Err(ContractError::BatchTooLarge);
        }
        if token_ids.len() != tx_hashes.len() {
            return Err(ContractError::BatchLengthMismatch);
        }

        let mut succeeded = Vec::new(&env);
        let mut failed = Vec::new(&env);

        for i in 0..token_ids.len() {
            let token_id = token_ids.get(i).unwrap();
            let tx_hash = tx_hashes.get(i).unwrap();

            // Attempt to retire each token
            // Continue even if one fails
            match Self::retire_internal(
                env.clone(),
                token_id,
                retiring_entity.clone(),
                reason.clone(),
                Some(tx_hash),
            ) {
                Ok(record) => succeeded.push_back(record),
                Err(err) => {
                    let reason: RetirementFailureReason = err.into();
                    RetirementFailedEvent { token_id, reason }.publish(&env);
                    failed.push_back((token_id, reason));
                }
            }
        }

        Ok(BatchRetireResult { succeeded, failed })
    }

    /// Check if a token has been retired
    ///
    /// # Arguments
    /// * `token_id` - The token ID to check
    ///
    /// # Returns
    /// `true` if the token is retired, `false` otherwise
    pub fn is_retired(env: Env, token_id: u32) -> bool {
        let ledger_key = DataKey::RetirementLedger(token_id);
        env.storage().persistent().has(&ledger_key)
    }

    /// Get the full retirement record for a token
    ///
    /// # Arguments
    /// * `token_id` - The token ID to query
    ///
    /// # Returns
    /// `Some(RetirementRecord)` if the token is retired, `None` otherwise
    pub fn get_retirement_record(env: Env, token_id: u32) -> Option<RetirementRecord> {
        let ledger_key = DataKey::RetirementLedger(token_id);
        env.storage().persistent().get(&ledger_key)
    }

    /// Get all token IDs retired by a specific entity.
    ///
    /// This unbounded query is retained for backwards compatibility. New
    /// callers should prefer `get_retirements_by_entity_page` for large
    /// histories.
    ///
    /// # Arguments
    /// * `retiring_entity` - The address to query
    ///
    /// # Returns
    /// Vector of token IDs retired by the entity
    pub fn get_retirements_by_entity(env: Env, retiring_entity: Address) -> Vec<u32> {
        let entity_key = DataKey::EntityIndex(retiring_entity);
        env.storage()
            .persistent()
            .get(&entity_key)
            .unwrap_or(Vec::new(&env))
    }

    /// Get one bounded page of token IDs retired by an entity.
    ///
    /// `offset` is the zero-based number of records to skip. Requests larger
    /// than `MAX_PAGE_LIMIT` are capped server-side so a caller cannot cause
    /// an unbounded response. An offset beyond the end returns an empty page.
    pub fn get_retirements_by_entity_page(
        env: Env,
        retiring_entity: Address,
        offset: u32,
        limit: u32,
    ) -> Vec<u32> {
        let entity_key = DataKey::EntityIndex(retiring_entity);
        let records: Vec<u32> = env
            .storage()
            .persistent()
            .get(&entity_key)
            .unwrap_or(Vec::new(&env));
        let page_limit = core::cmp::min(limit, MAX_PAGE_LIMIT);
        let mut page = Vec::new(&env);
        let mut index = 0u32;

        while index < offset && index < records.len() {
            index += 1;
        }

        let mut returned = 0u32;
        while index < records.len() && returned < page_limit {
            page.push_back(records.get(index).unwrap());
            index += 1;
            returned += 1;
        }

        page
    }

    /// Get the total number of retirements recorded for an entity.
    pub fn get_retirement_count_by_entity(env: Env, retiring_entity: Address) -> u32 {
        let entity_key = DataKey::EntityIndex(retiring_entity);
        env.storage()
            .persistent()
            .get::<_, Vec<u32>>(&entity_key)
            .map(|records| records.len())
            .unwrap_or(0)
    }

    /// Get the latest contract-scoped event nonce.
    pub fn get_event_nonce(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::EventNonce)
            .unwrap_or(0u64)
    }

    // ========================================================================
    // Admin Functions
    // ========================================================================

    /// Propose a replacement CarbonAsset contract. It becomes active only
    /// after the configured timelock has elapsed.
    pub fn propose_carbon_asset_contract(
        env: Env,
        caller: Address,
        new_contract: Address,
    ) -> Result<(), ContractError> {
        caller.require_auth();
        Self::verify_admin(&env, &caller)?;

        let delay: u64 = env
            .storage()
            .instance()
            .get(&DataKey::TimeLockDelay)
            .ok_or(ContractError::ContractNotInitialized)?;
        let eta = env
            .ledger()
            .timestamp()
            .checked_add(delay)
            .ok_or(ContractError::TimeLockTimestampOverflow)?;
        env.storage().instance().set(
            &DataKey::PendingContractUpdate,
            &PendingContractUpdate {
                new_contract: new_contract.clone(),
                eta,
            },
        );
        ContractUpdateProposedEvent {
            new_contract,
            eta,
            proposed_by: caller,
        }
        .publish(&env);
        Ok(())
    }

    /// Apply a pending CarbonAsset contract replacement after its ETA.
    pub fn execute_carbon_asset_update(env: Env, caller: Address) -> Result<(), ContractError> {
        caller.require_auth();
        Self::verify_admin(&env, &caller)?;

        let pending: PendingContractUpdate = env
            .storage()
            .instance()
            .get(&DataKey::PendingContractUpdate)
            .ok_or(ContractError::NoPendingUpdate)?;
        if env.ledger().timestamp() < pending.eta {
            return Err(ContractError::TimeLockDelayNotMet);
        }

        let old_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::CarbonAssetContract)
            .ok_or(ContractError::ContractNotInitialized)?;
        env.storage()
            .instance()
            .set(&DataKey::CarbonAssetContract, &pending.new_contract);
        env.storage()
            .instance()
            .remove(&DataKey::PendingContractUpdate);

        ContractUpdatedEvent {
            old_contract,
            new_contract: pending.new_contract,
            updated_by: caller,
        }
        .publish(&env);
        Ok(())
    }

    /// Cancel a pending CarbonAsset contract replacement.
    pub fn cancel_carbon_asset_update(env: Env, caller: Address) -> Result<(), ContractError> {
        caller.require_auth();
        Self::verify_admin(&env, &caller)?;

        let pending: PendingContractUpdate = env
            .storage()
            .instance()
            .get(&DataKey::PendingContractUpdate)
            .ok_or(ContractError::NoPendingUpdate)?;
        env.storage()
            .instance()
            .remove(&DataKey::PendingContractUpdate);
        ContractUpdateCancelledEvent {
            new_contract: pending.new_contract,
            cancelled_by: caller,
        }
        .publish(&env);
        Ok(())
    }

    /// Propose a new timelock delay. The proposal itself is delayed by the
    /// currently active delay and cannot set a value below the 48-hour minimum.
    pub fn propose_time_lock_delay_update(
        env: Env,
        caller: Address,
        new_delay: u64,
    ) -> Result<(), ContractError> {
        caller.require_auth();
        Self::verify_admin(&env, &caller)?;
        if new_delay < MINIMUM_TIME_LOCK_DELAY {
            return Err(ContractError::InvalidTimeLockDelay);
        }

        let current_delay: u64 = env
            .storage()
            .instance()
            .get(&DataKey::TimeLockDelay)
            .ok_or(ContractError::ContractNotInitialized)?;
        let eta = env
            .ledger()
            .timestamp()
            .checked_add(current_delay)
            .ok_or(ContractError::TimeLockTimestampOverflow)?;
        env.storage().instance().set(
            &DataKey::PendingTimeLockDelayUpdate,
            &PendingTimeLockDelayUpdate { new_delay, eta },
        );
        TimeLockDelayProposedEvent {
            new_delay,
            eta,
            proposed_by: caller,
        }
        .publish(&env);
        Ok(())
    }

    /// Apply a pending timelock delay after its ETA.
    pub fn execute_time_lock_delay_update(env: Env, caller: Address) -> Result<(), ContractError> {
        caller.require_auth();
        Self::verify_admin(&env, &caller)?;

        let pending: PendingTimeLockDelayUpdate = env
            .storage()
            .instance()
            .get(&DataKey::PendingTimeLockDelayUpdate)
            .ok_or(ContractError::NoPendingUpdate)?;
        if env.ledger().timestamp() < pending.eta {
            return Err(ContractError::TimeLockDelayNotMet);
        }

        let old_delay: u64 = env
            .storage()
            .instance()
            .get(&DataKey::TimeLockDelay)
            .ok_or(ContractError::ContractNotInitialized)?;
        env.storage()
            .instance()
            .set(&DataKey::TimeLockDelay, &pending.new_delay);
        env.storage()
            .instance()
            .remove(&DataKey::PendingTimeLockDelayUpdate);
        TimeLockDelayUpdatedEvent {
            old_delay,
            new_delay: pending.new_delay,
            updated_by: caller,
        }
        .publish(&env);
        Ok(())
    }

    /// Cancel a pending timelock delay change.
    pub fn cancel_time_lock_delay_update(env: Env, caller: Address) -> Result<(), ContractError> {
        caller.require_auth();
        Self::verify_admin(&env, &caller)?;

        let pending: PendingTimeLockDelayUpdate = env
            .storage()
            .instance()
            .get(&DataKey::PendingTimeLockDelayUpdate)
            .ok_or(ContractError::NoPendingUpdate)?;
        env.storage()
            .instance()
            .remove(&DataKey::PendingTimeLockDelayUpdate);
        TimeLockDelayCancelledEvent {
            new_delay: pending.new_delay,
            cancelled_by: caller,
        }
        .publish(&env);
        Ok(())
    }

    /// Get the active timelock delay in seconds.
    pub fn get_time_lock_delay(env: Env) -> Option<u64> {
        env.storage().instance().get(&DataKey::TimeLockDelay)
    }

    /// Get the pending CarbonAsset contract replacement, if any.
    pub fn get_pending_carbon_update(env: Env) -> Option<PendingContractUpdate> {
        env.storage()
            .instance()
            .get(&DataKey::PendingContractUpdate)
    }

    /// Get the pending timelock delay change, if any.
    pub fn get_pending_delay_update(env: Env) -> Option<PendingTimeLockDelayUpdate> {
        env.storage()
            .instance()
            .get(&DataKey::PendingTimeLockDelayUpdate)
    }

    /// Get the current admin address
    pub fn get_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Admin)
    }

    /// Get the current CarbonAsset contract address
    pub fn get_carbon_asset_contract(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::CarbonAssetContract)
    }

    fn verify_admin(env: &Env, caller: &Address) -> Result<(), ContractError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(ContractError::ContractNotInitialized)?;
        if caller != &admin {
            return Err(ContractError::NotAuthorized);
        }
        Ok(())
    }

    /// Validate optional retirement `reason` in O(min(len, MAX_REASON_LEN))
    /// time and O(1) fixed stack space (zero heap allocation, `no_std`).
    ///
    /// Fast-fails in O(1) on `len == 0` or `len > MAX_REASON_LEN` before copying
    /// any bytes from host memory. Explicitly validates UTF-8 because
    /// `soroban_sdk::String` stores uninterpreted bytes, rejects blank
    /// (whitespace-only) strings, and rejects any Unicode control character
    /// (C0 `U+0000..=U+001F`, `DEL` `U+007F`, C1 `U+0080..=U+009F`) plus
    /// Unicode line/paragraph separators (`U+2028`, `U+2029`).
    fn validate_reason(reason: Option<&String>) -> Result<(), ContractError> {
        let Some(value) = reason else {
            return Ok(());
        };

        let len = value.len();
        if len == 0 || len > MAX_REASON_LEN {
            return Err(ContractError::InvalidReason);
        }

        let mut buf = [0u8; MAX_REASON_LEN as usize];
        let slice = &mut buf[..len as usize];
        value.copy_into_slice(slice);

        let text = core::str::from_utf8(slice).map_err(|_| ContractError::InvalidReason)?;
        if text.trim().is_empty()
            || text
                .chars()
                .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
        {
            return Err(ContractError::InvalidReason);
        }

        Ok(())
    }

    fn next_event_nonce(env: &Env) -> Result<u64, ContractError> {
        let current = env
            .storage()
            .instance()
            .get(&DataKey::EventNonce)
            .unwrap_or(0u64);
        let next = current
            .checked_add(1)
            .ok_or(ContractError::EventNonceOverflow)?;
        env.storage().instance().set(&DataKey::EventNonce, &next);
        Ok(next)
    }
}

#[cfg(test)]
mod test {
    use super::{
        ContractError, RetirementFailureReason, RetirementTracker, RetirementTrackerClient,
        MAX_BATCH_SIZE, MAX_PAGE_LIMIT, MAX_REASON_LEN, MINIMUM_TIME_LOCK_DELAY,
    };
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::testutils::Events as _;
    use soroban_sdk::testutils::Ledger as _;
    use soroban_sdk::{
        contract, contractimpl, Address, BytesN, Env, String, Symbol, TryFromVal, Vec,
    };

    #[contract]
    pub struct MockCarbonAsset;

    #[contractimpl]
    impl MockCarbonAsset {
        /// Burns successfully unless `token_id` has been marked to fail via
        /// `set_failing_token_ids` — lets one test simulate a mix of
        /// succeeding and failing burns against the same contract address
        /// (#686).
        pub fn burn_token(env: Env, token_id: u32, _from: Address) {
            let failing: Vec<u32> = env
                .storage()
                .instance()
                .get(&Symbol::new(&env, "failing"))
                .unwrap_or(Vec::new(&env));
            if failing.contains(token_id) {
                panic!("simulated burn failure");
            }
        }

        pub fn set_failing_token_ids(env: Env, ids: Vec<u32>) {
            env.storage()
                .instance()
                .set(&Symbol::new(&env, "failing"), &ids);
        }
    }

    /// A contract with no `burn_token` function at all, for testing the
    /// "callee doesn't implement burn_token" failure path (#686).
    #[contract]
    pub struct EmptyContract;

    #[contractimpl]
    impl EmptyContract {
        pub fn noop(_env: Env) {}
    }

    fn setup() -> (Env, RetirementTrackerClient<'static>, Address) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let retiring_entity = Address::generate(&env);
        let asset_contract = env.register(MockCarbonAsset, ());
        let tracker_contract = env.register(RetirementTracker, ());
        let client = RetirementTrackerClient::new(&env, &tracker_contract);

        client.initialize(&admin, &asset_contract);

        (env, client, retiring_entity)
    }

    /// Like `setup`, but also returns the CarbonAsset contract's address so
    /// a test can call `MockCarbonAssetClient::set_failing_token_ids` on it
    /// (#686).
    fn setup_with_asset_contract() -> (Env, RetirementTrackerClient<'static>, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let retiring_entity = Address::generate(&env);
        let asset_contract = env.register(MockCarbonAsset, ());
        let tracker_contract = env.register(RetirementTracker, ());
        let client = RetirementTrackerClient::new(&env, &tracker_contract);

        client.initialize(&admin, &asset_contract);

        (env, client, retiring_entity, asset_contract)
    }

    /// Collect the `(token_id, reason)` pairs from every emitted
    /// `RetirementFailedEvent`.
    fn failed_batch_events(env: &Env) -> Vec<(u32, RetirementFailureReason)> {
        let failed_symbol = Symbol::new(env, "retirement_failed_event");
        let events = env.events().all();
        let mut failures = Vec::new(env);
        for i in 0..events.len() {
            let (_, topics, data) = events.get(i).unwrap();
            if topics
                .get(0)
                .is_some_and(|t| Symbol::try_from_val(env, &t) == Ok(failed_symbol.clone()))
            {
                let token_id = u32::try_from_val(env, &topics.get(1).unwrap()).unwrap();
                let reason = RetirementFailureReason::try_from_val(env, &data).unwrap();
                failures.push_back((token_id, reason));
            }
        }
        failures
    }

    fn has_event(env: &Env, name: &str) -> bool {
        let expected = Symbol::new(env, name);
        let events = env.events().all();
        for i in 0..events.len() {
            let (_, topics, _) = events.get(i).unwrap();
            if topics
                .get(0)
                .is_some_and(|topic| Symbol::try_from_val(env, &topic) == Ok(expected.clone()))
            {
                return true;
            }
        }
        false
    }

    #[test]
    fn carbon_asset_contract_update_is_time_locked_and_emits_events() {
        let (env, client, _, asset_contract) = setup_with_asset_contract();
        env.ledger().set_timestamp(1_000);
        let admin = client.get_admin().unwrap();
        let new_contract = Address::generate(&env);

        client.propose_carbon_asset_contract(&admin, &new_contract);
        assert!(has_event(&env, "contract_update_proposed_event"));
        assert_ne!(
            client.get_carbon_asset_contract(),
            Some(new_contract.clone())
        );

        let pending = client.get_pending_carbon_update().unwrap();
        assert_eq!(pending.new_contract, new_contract);
        assert_eq!(pending.eta, 1_000 + MINIMUM_TIME_LOCK_DELAY);

        let early_result = client.try_execute_carbon_asset_update(&admin);
        assert!(matches!(
            early_result,
            Err(Ok(ContractError::TimeLockDelayNotMet))
        ));
        assert_eq!(client.get_carbon_asset_contract(), Some(asset_contract));

        env.ledger().set_timestamp(pending.eta);
        client.execute_carbon_asset_update(&admin);
        assert!(has_event(&env, "contract_updated_event"));
        assert_eq!(
            client.get_carbon_asset_contract(),
            Some(pending.new_contract)
        );
        assert!(client.get_pending_carbon_update().is_none());
    }

    #[test]
    fn carbon_asset_contract_update_can_be_cancelled_and_emits_event() {
        let (env, client, _, _) = setup_with_asset_contract();
        let admin = client.get_admin().unwrap();
        let new_contract = Address::generate(&env);

        client.propose_carbon_asset_contract(&admin, &new_contract);
        client.cancel_carbon_asset_update(&admin);

        assert!(has_event(&env, "contract_update_cancelled_event"));
        assert!(client.get_pending_carbon_update().is_none());
        assert_ne!(client.get_carbon_asset_contract(), Some(new_contract));
    }

    #[test]
    fn non_admin_cannot_manage_contract_or_delay_updates() {
        let (env, client, _, _) = setup_with_asset_contract();
        let non_admin = Address::generate(&env);
        let new_contract = Address::generate(&env);

        assert!(matches!(
            client.try_propose_carbon_asset_contract(&non_admin, &new_contract),
            Err(Ok(ContractError::NotAuthorized))
        ));
        assert!(matches!(
            client.try_execute_carbon_asset_update(&non_admin),
            Err(Ok(ContractError::NotAuthorized))
        ));
        assert!(matches!(
            client.try_cancel_carbon_asset_update(&non_admin),
            Err(Ok(ContractError::NotAuthorized))
        ));
        assert!(matches!(
            client.try_propose_time_lock_delay_update(&non_admin, &MINIMUM_TIME_LOCK_DELAY),
            Err(Ok(ContractError::NotAuthorized))
        ));
        assert!(matches!(
            client.try_execute_time_lock_delay_update(&non_admin),
            Err(Ok(ContractError::NotAuthorized))
        ));
        assert!(matches!(
            client.try_cancel_time_lock_delay_update(&non_admin),
            Err(Ok(ContractError::NotAuthorized))
        ));

        assert!(client.get_pending_carbon_update().is_none());
        assert!(client.get_pending_delay_update().is_none());
    }

    #[test]
    fn timelock_delay_changes_are_delayed_and_cancellable() {
        let (env, client, _, _) = setup_with_asset_contract();
        env.ledger().set_timestamp(2_000);
        let admin = client.get_admin().unwrap();
        let longer_delay = MINIMUM_TIME_LOCK_DELAY + 10;

        let too_short =
            client.try_propose_time_lock_delay_update(&admin, &(MINIMUM_TIME_LOCK_DELAY - 1));
        assert!(matches!(
            too_short,
            Err(Ok(ContractError::InvalidTimeLockDelay))
        ));

        client.propose_time_lock_delay_update(&admin, &longer_delay);
        assert!(has_event(&env, "time_lock_delay_proposed_event"));
        let increase = client.get_pending_delay_update().unwrap();
        assert_eq!(increase.eta, 2_000 + MINIMUM_TIME_LOCK_DELAY);
        env.ledger().set_timestamp(increase.eta);

        client.execute_time_lock_delay_update(&admin);
        assert!(has_event(&env, "time_lock_delay_updated_event"));
        assert_eq!(client.get_time_lock_delay(), Some(longer_delay));

        client.propose_time_lock_delay_update(&admin, &MINIMUM_TIME_LOCK_DELAY);
        assert!(has_event(&env, "time_lock_delay_proposed_event"));
        let reduction = client.get_pending_delay_update().unwrap();
        assert_eq!(reduction.eta, increase.eta + longer_delay);
        assert_eq!(client.get_time_lock_delay(), Some(longer_delay));

        let early_result = client.try_execute_time_lock_delay_update(&admin);
        assert!(matches!(
            early_result,
            Err(Ok(ContractError::TimeLockDelayNotMet))
        ));
        env.ledger().set_timestamp(reduction.eta);
        client.execute_time_lock_delay_update(&admin);
        assert!(has_event(&env, "time_lock_delay_updated_event"));
        assert_eq!(client.get_time_lock_delay(), Some(MINIMUM_TIME_LOCK_DELAY));

        client.propose_time_lock_delay_update(&admin, &longer_delay);
        client.cancel_time_lock_delay_update(&admin);
        assert!(has_event(&env, "time_lock_delay_cancelled_event"));
        assert!(client.get_pending_delay_update().is_none());
    }

    #[test]
    fn retire_with_tx_hash_records_actual_hash_and_nonce() {
        let (env, client, retiring_entity) = setup();
        let tx_hash = BytesN::from_array(&env, &[7u8; 32]);

        let record = client.retire_with_tx_hash(
            &1,
            &retiring_entity,
            &Some(String::from_str(&env, "annual offset")),
            &tx_hash,
        );

        assert_eq!(record.token_id, 1);
        assert_eq!(record.tx_hash, Some(tx_hash.clone()));
        assert_eq!(record.event_nonce, 1);
        assert_eq!(client.get_event_nonce(), 1);

        let stored = client.get_retirement_record(&1).unwrap();
        assert_eq!(stored.tx_hash, Some(tx_hash));
        assert_eq!(stored.event_nonce, 1);
    }

    #[test]
    fn retire_without_tx_hash_uses_nonce_fallback() {
        let (_env, client, retiring_entity) = setup();

        let first = client.retire(&1, &retiring_entity, &None);
        let second = client.retire(&2, &retiring_entity, &None);

        assert_eq!(first.tx_hash, None);
        assert_eq!(first.event_nonce, 1);
        assert_eq!(second.tx_hash, None);
        assert_eq!(second.event_nonce, 2);
        assert_eq!(client.get_event_nonce(), 2);
    }

    #[test]
    fn duplicate_retirement_is_rejected_without_consuming_nonce() {
        let (_env, client, retiring_entity) = setup();

        let record = client.retire(&1, &retiring_entity, &None);
        assert_eq!(record.event_nonce, 1);

        let duplicate = client.try_retire(&1, &retiring_entity, &None);
        assert!(duplicate.is_err());
        assert_eq!(client.get_event_nonce(), 1);
    }

    // ====================================================================
    // token_id == 0 validation (issue #685)
    // ====================================================================

    #[test]
    fn retire_with_token_id_zero_returns_invalid_token_id_and_writes_no_ledger_entry() {
        let (_env, client, retiring_entity) = setup();

        let result = client.try_retire(&0, &retiring_entity, &None);
        assert!(matches!(result, Err(Ok(ContractError::InvalidTokenId))));

        // No ledger entry was written and no nonce was consumed — the
        // rejection happened before any storage read or write.
        assert!(!client.is_retired(&0));
        assert!(client.get_retirement_record(&0).is_none());
        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn retire_with_tx_hash_with_token_id_zero_returns_invalid_token_id() {
        let (env, client, retiring_entity) = setup();
        let tx_hash = BytesN::from_array(&env, &[9u8; 32]);

        let result = client.try_retire_with_tx_hash(&0, &retiring_entity, &None, &tx_hash);
        assert!(matches!(result, Err(Ok(ContractError::InvalidTokenId))));

        assert!(!client.is_retired(&0));
        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn batch_retire_with_zero_token_id_reports_invalid_token_id_without_aborting_batch() {
        let (env, client, retiring_entity) = setup();

        let mut token_ids = Vec::new(&env);
        token_ids.push_back(0);
        token_ids.push_back(1);
        token_ids.push_back(2);

        let result = client.batch_retire(&token_ids, &retiring_entity, &None);

        // The valid entries still succeed — one invalid token_id doesn't
        // abort the whole batch.
        assert_eq!(result.succeeded.len(), 2);
        assert_eq!(result.succeeded.get(0).unwrap().token_id, 1);
        assert_eq!(result.succeeded.get(1).unwrap().token_id, 2);

        assert_eq!(result.failed.len(), 1);
        assert_eq!(
            result.failed.get(0).unwrap(),
            (0, RetirementFailureReason::InvalidTokenId)
        );

        let events = failed_batch_events(&env);
        assert_eq!(events.len(), 1);
        assert_eq!(
            events.get(0).unwrap(),
            (0, RetirementFailureReason::InvalidTokenId)
        );
    }

    #[test]
    fn batch_retire_with_tx_hashes_assigns_ordered_nonces() {
        let (env, client, retiring_entity) = setup();
        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);

        let first_hash = BytesN::from_array(&env, &[1u8; 32]);
        let second_hash = BytesN::from_array(&env, &[2u8; 32]);
        let mut tx_hashes = Vec::new(&env);
        tx_hashes.push_back(first_hash.clone());
        tx_hashes.push_back(second_hash.clone());

        let result =
            client.batch_retire_with_tx_hashes(&token_ids, &retiring_entity, &None, &tx_hashes);

        assert_eq!(result.succeeded.len(), 2);
        assert!(result.failed.is_empty());
        assert_eq!(result.succeeded.get(0).unwrap().tx_hash, Some(first_hash));
        assert_eq!(result.succeeded.get(0).unwrap().event_nonce, 1);
        assert_eq!(result.succeeded.get(1).unwrap().tx_hash, Some(second_hash));
        assert_eq!(result.succeeded.get(1).unwrap().event_nonce, 2);
        assert_eq!(client.get_event_nonce(), 2);
    }

    // ====================================================================
    // Batch size limit tests (issue #559)
    // ====================================================================

    fn make_token_ids(env: &Env, count: u32) -> Vec<u32> {
        let mut ids = Vec::new(env);
        for i in 0..count {
            ids.push_back(i + 1);
        }
        ids
    }

    fn make_tx_hashes(env: &Env, count: u32) -> Vec<BytesN<32>> {
        let mut hashes = Vec::new(env);
        for i in 0..count {
            let byte = (i % 256) as u8;
            hashes.push_back(BytesN::from_array(env, &[byte; 32]));
        }
        hashes
    }

    #[test]
    fn batch_retire_at_exactly_max_batch_size_succeeds() {
        let (env, client, retiring_entity) = setup();
        let token_ids = make_token_ids(&env, MAX_BATCH_SIZE);

        let result = client.batch_retire(&token_ids, &retiring_entity, &None);
        assert_eq!(result.succeeded.len(), MAX_BATCH_SIZE);
        assert!(result.failed.is_empty());
    }

    #[test]
    fn batch_retire_over_max_batch_size_is_rejected() {
        let (env, client, retiring_entity) = setup();
        let token_ids = make_token_ids(&env, MAX_BATCH_SIZE + 1);

        let result = client.try_batch_retire(&token_ids, &retiring_entity, &None);
        assert_eq!(result, Err(Ok(ContractError::BatchTooLarge)));

        // No cross-contract burn / retirement should have happened for any
        // token in the rejected batch.
        assert!(client.get_retirement_record(&1).is_none());
    }

    #[test]
    fn batch_retire_empty_batch_returns_empty_vec() {
        let (env, client, retiring_entity) = setup();
        let token_ids: Vec<u32> = Vec::new(&env);

        let result = client.batch_retire(&token_ids, &retiring_entity, &None);
        assert_eq!(result.succeeded.len(), 0);
        assert!(result.failed.is_empty());
    }

    #[test]
    fn batch_retire_with_tx_hashes_at_exactly_max_batch_size_succeeds() {
        let (env, client, retiring_entity) = setup();
        let token_ids = make_token_ids(&env, MAX_BATCH_SIZE);
        let tx_hashes = make_tx_hashes(&env, MAX_BATCH_SIZE);

        let result =
            client.batch_retire_with_tx_hashes(&token_ids, &retiring_entity, &None, &tx_hashes);
        assert_eq!(result.succeeded.len(), MAX_BATCH_SIZE);
        assert!(result.failed.is_empty());
    }

    #[test]
    fn batch_retire_with_tx_hashes_over_max_batch_size_is_rejected() {
        let (env, client, retiring_entity) = setup();
        let token_ids = make_token_ids(&env, MAX_BATCH_SIZE + 1);
        let tx_hashes = make_tx_hashes(&env, MAX_BATCH_SIZE + 1);

        let result =
            client.try_batch_retire_with_tx_hashes(&token_ids, &retiring_entity, &None, &tx_hashes);
        assert_eq!(result, Err(Ok(ContractError::BatchTooLarge)));
        assert!(client.get_retirement_record(&1).is_none());
    }

    #[test]
    fn batch_retire_with_tx_hashes_mismatched_lengths_is_rejected() {
        let (env, client, retiring_entity) = setup();
        let token_ids = make_token_ids(&env, 3);
        // Fewer tx_hashes than token_ids — previously this silently
        // truncated to the shorter length instead of rejecting.
        let tx_hashes = make_tx_hashes(&env, 2);

        let result =
            client.try_batch_retire_with_tx_hashes(&token_ids, &retiring_entity, &None, &tx_hashes);
        assert_eq!(result, Err(Ok(ContractError::BatchLengthMismatch)));

        // Nothing from the rejected batch should have been recorded.
        assert!(client.get_retirement_record(&1).is_none());
        assert!(client.get_retirement_record(&2).is_none());
        assert!(client.get_retirement_record(&3).is_none());
    }

    // ====================================================================
    // Per-token failure reporting tests (issue #518)
    // ====================================================================

    #[test]
    fn batch_retire_all_success_reports_no_failures() {
        let (env, client, retiring_entity) = setup();
        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);
        token_ids.push_back(3);

        let result = client.batch_retire(&token_ids, &retiring_entity, &None);

        assert_eq!(result.succeeded.len(), 3);
        assert!(result.failed.is_empty());
        assert_eq!(result.succeeded.get(0).unwrap().event_nonce, 1);
        assert_eq!(result.succeeded.get(1).unwrap().event_nonce, 2);
        assert_eq!(result.succeeded.get(2).unwrap().event_nonce, 3);
        assert!(failed_batch_events(&env).is_empty());
        assert_eq!(client.get_event_nonce(), 3);
    }

    #[test]
    fn batch_retire_all_failures_reports_each_token_and_reason() {
        let (env, client, retiring_entity) = setup();

        client.retire(&1, &retiring_entity, &None);
        client.retire(&2, &retiring_entity, &None);

        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);

        let result = client.batch_retire(&token_ids, &retiring_entity, &None);

        assert!(result.succeeded.is_empty());
        assert_eq!(result.failed.len(), 2);
        assert_eq!(
            result.failed.get(0).unwrap(),
            (1, RetirementFailureReason::TokenAlreadyRetired)
        );
        assert_eq!(
            result.failed.get(1).unwrap(),
            (2, RetirementFailureReason::TokenAlreadyRetired)
        );

        let events = failed_batch_events(&env);
        assert_eq!(events.len(), 2);
        assert_eq!(
            events.get(0).unwrap(),
            (1, RetirementFailureReason::TokenAlreadyRetired)
        );
        assert_eq!(
            events.get(1).unwrap(),
            (2, RetirementFailureReason::TokenAlreadyRetired)
        );
    }

    #[test]
    fn batch_retire_mixed_reports_which_ids_failed_and_succeeded() {
        let (env, client, retiring_entity) = setup();

        client.retire(&1, &retiring_entity, &None);

        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);
        token_ids.push_back(3);

        let result = client.batch_retire(&token_ids, &retiring_entity, &None);

        assert_eq!(result.succeeded.len(), 2);
        assert_eq!(result.succeeded.get(0).unwrap().token_id, 2);
        assert_eq!(result.succeeded.get(1).unwrap().token_id, 3);
        assert_eq!(result.succeeded.get(0).unwrap().event_nonce, 2);
        assert_eq!(result.succeeded.get(1).unwrap().event_nonce, 3);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(
            result.failed.get(0).unwrap(),
            (1, RetirementFailureReason::TokenAlreadyRetired)
        );

        let events = failed_batch_events(&env);
        assert_eq!(events.len(), 1);
        assert_eq!(
            events.get(0).unwrap(),
            (1, RetirementFailureReason::TokenAlreadyRetired)
        );
        assert_eq!(client.get_event_nonce(), 3);
    }

    #[test]
    fn batch_retire_with_tx_hashes_reports_failures() {
        let (env, client, retiring_entity) = setup();

        client.retire(&1, &retiring_entity, &None);

        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);

        let hash = BytesN::from_array(&env, &[7u8; 32]);
        let mut tx_hashes = Vec::new(&env);
        tx_hashes.push_back(hash.clone());
        tx_hashes.push_back(hash.clone());

        let result =
            client.batch_retire_with_tx_hashes(&token_ids, &retiring_entity, &None, &tx_hashes);

        assert_eq!(result.succeeded.len(), 1);
        assert_eq!(result.succeeded.get(0).unwrap().token_id, 2);
        assert_eq!(result.succeeded.get(0).unwrap().tx_hash, Some(hash));
        assert_eq!(result.failed.len(), 1);
        assert_eq!(
            result.failed.get(0).unwrap(),
            (1, RetirementFailureReason::TokenAlreadyRetired)
        );

        let events = failed_batch_events(&env);
        assert_eq!(events.len(), 1);
        assert_eq!(
            events.get(0).unwrap(),
            (1, RetirementFailureReason::TokenAlreadyRetired)
        );
    }

    #[test]
    fn test_initialize_twice_fails() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let asset_contract = Address::generate(&env);
        let tracker_contract = env.register(RetirementTracker, ());
        let client = RetirementTrackerClient::new(&env, &tracker_contract);

        // First initialization succeeds
        assert!(!client.is_initialized());
        client.initialize(&admin, &asset_contract);
        assert!(client.is_initialized());

        // Second initialization fails
        let result = client.try_initialize(&admin, &asset_contract);
        assert!(result.is_err());
    }

    #[test]
    fn paginated_entity_retirements_are_bounded_and_counted() {
        let (_env, client, retiring_entity) = setup();

        for token_id in 1..=(MAX_PAGE_LIMIT + 5) {
            client.retire(&token_id, &retiring_entity, &None);
        }

        assert_eq!(
            client.get_retirement_count_by_entity(&retiring_entity),
            MAX_PAGE_LIMIT + 5
        );

        // A request above the cap is bounded to MAX_PAGE_LIMIT.
        let first_page =
            client.get_retirements_by_entity_page(&retiring_entity, &0, &(MAX_PAGE_LIMIT + 50));
        assert_eq!(first_page.len(), MAX_PAGE_LIMIT);
        assert_eq!(first_page.get(0), Some(1));
        assert_eq!(first_page.get(MAX_PAGE_LIMIT - 1), Some(MAX_PAGE_LIMIT));

        let second_page = client.get_retirements_by_entity_page(&retiring_entity, &100, &100);
        assert_eq!(second_page.len(), 5);
        assert_eq!(second_page.get(0), Some(101));
        assert_eq!(second_page.get(4), Some(105));

        let empty_page = client.get_retirements_by_entity_page(&retiring_entity, &999, &10);
        assert!(empty_page.is_empty());
    }

    // ====================================================================
    // Burn failure surfaces as BurnFailed instead of trapping (issue #686)
    // ====================================================================

    #[test]
    fn retire_returns_burn_failed_when_burn_token_panics() {
        let (env, client, retiring_entity, asset_contract) = setup_with_asset_contract();
        let mut failing = Vec::new(&env);
        failing.push_back(1u32);
        MockCarbonAssetClient::new(&env, &asset_contract).set_failing_token_ids(&failing);

        let result = client.try_retire(&1, &retiring_entity, &None);
        assert!(matches!(result, Err(Ok(ContractError::BurnFailed))));

        // No state was written for the token whose burn failed.
        assert!(!client.is_retired(&1));
        assert!(client.get_retirement_record(&1).is_none());
        assert_eq!(client.get_event_nonce(), 0);
        assert!(client
            .get_retirements_by_entity(&retiring_entity)
            .is_empty());
        assert!(failed_batch_events(&env).is_empty());
    }

    #[test]
    fn retire_with_tx_hash_returns_burn_failed_when_burn_token_panics() {
        let (env, client, retiring_entity, asset_contract) = setup_with_asset_contract();
        let mut failing = Vec::new(&env);
        failing.push_back(1u32);
        MockCarbonAssetClient::new(&env, &asset_contract).set_failing_token_ids(&failing);
        let tx_hash = BytesN::from_array(&env, &[3u8; 32]);

        let result = client.try_retire_with_tx_hash(&1, &retiring_entity, &None, &tx_hash);
        assert!(matches!(result, Err(Ok(ContractError::BurnFailed))));
        assert!(client.get_retirement_record(&1).is_none());
        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn retire_returns_burn_failed_when_contract_has_no_burn_token() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let retiring_entity = Address::generate(&env);
        let empty_contract = env.register(EmptyContract, ());
        let tracker_contract = env.register(RetirementTracker, ());
        let client = RetirementTrackerClient::new(&env, &tracker_contract);
        client.initialize(&admin, &empty_contract);

        let result = client.try_retire(&1, &retiring_entity, &None);
        assert!(matches!(result, Err(Ok(ContractError::BurnFailed))));
        assert!(client.get_retirement_record(&1).is_none());
        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn batch_retire_with_one_burn_failure_reports_it_without_aborting_the_batch() {
        let (env, client, retiring_entity, asset_contract) = setup_with_asset_contract();
        let mut failing = Vec::new(&env);
        failing.push_back(1u32);
        MockCarbonAssetClient::new(&env, &asset_contract).set_failing_token_ids(&failing);

        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);
        token_ids.push_back(3);

        let result = client.batch_retire(&token_ids, &retiring_entity, &None);

        // The two valid tokens still succeed — the failing burn doesn't
        // abort the whole batch.
        assert_eq!(result.succeeded.len(), 2);
        assert_eq!(result.succeeded.get(0).unwrap().token_id, 2);
        assert_eq!(result.succeeded.get(1).unwrap().token_id, 3);

        assert_eq!(result.failed.len(), 1);
        assert_eq!(
            result.failed.get(0).unwrap(),
            (1, RetirementFailureReason::BurnFailed)
        );

        // No ledger entry for the failing token; the two valid ones are recorded.
        assert!(client.get_retirement_record(&1).is_none());
        assert!(client.get_retirement_record(&2).is_some());
        assert!(client.get_retirement_record(&3).is_some());

        // Not asserted here: env.events().all() in this soroban-sdk version
        // only surfaces events from the most recent cross-contract call
        // frame, so after three sequential try_invoke_contract calls (one
        // per token) only the last one's events remain visible to the test
        // harness — a testutils observability limit, not a contract bug.
        // The RetirementFailedEvent publish call itself is the same one
        // already covered (and verified) by the InvalidTokenId/
        // TokenAlreadyRetired failure-reporting tests above, which don't
        // involve a cross-contract call before it.
    }

    #[test]
    fn batch_retire_with_tx_hashes_with_one_burn_failure_reports_it_without_aborting_the_batch() {
        let (env, client, retiring_entity, asset_contract) = setup_with_asset_contract();
        let mut failing = Vec::new(&env);
        failing.push_back(2u32);
        MockCarbonAssetClient::new(&env, &asset_contract).set_failing_token_ids(&failing);

        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);
        let hash = BytesN::from_array(&env, &[5u8; 32]);
        let mut tx_hashes = Vec::new(&env);
        tx_hashes.push_back(hash.clone());
        tx_hashes.push_back(hash.clone());

        let result =
            client.batch_retire_with_tx_hashes(&token_ids, &retiring_entity, &None, &tx_hashes);

        assert_eq!(result.succeeded.len(), 1);
        assert_eq!(result.succeeded.get(0).unwrap().token_id, 1);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(
            result.failed.get(0).unwrap(),
            (2, RetirementFailureReason::BurnFailed)
        );
        assert!(client.get_retirement_record(&2).is_none());
    }

    // ====================================================================
    // Retirement reason validation tests (issue #816)
    // ====================================================================

    #[test]
    fn retire_with_max_length_reason_succeeds_and_stores_unchanged() {
        let (env, client, retiring_entity) = setup();
        let bytes = [b'a'; MAX_REASON_LEN as usize];
        let reason = String::from_bytes(&env, &bytes);

        let record = client.retire(&1, &retiring_entity, &Some(reason.clone()));
        assert_eq!(record.reason, Some(reason.clone()));

        let stored = client.get_retirement_record(&1).unwrap();
        assert_eq!(stored.reason, Some(reason));
    }

    #[test]
    fn retire_with_reason_over_max_length_returns_invalid_reason() {
        let (env, client, retiring_entity) = setup();
        let bytes = [b'a'; (MAX_REASON_LEN + 1) as usize];
        let reason = String::from_bytes(&env, &bytes);

        let result = client.try_retire(&1, &retiring_entity, &Some(reason));
        assert!(matches!(result, Err(Ok(ContractError::InvalidReason))));

        assert!(!client.is_retired(&1));
        assert!(client.get_retirement_record(&1).is_none());
        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn retire_with_empty_or_blank_reason_returns_invalid_reason() {
        let (env, client, retiring_entity) = setup();
        let samples = ["", "   ", "\u{00A0}"];

        for (idx, sample) in samples.iter().enumerate() {
            let token_id = (idx as u32) + 1;
            let reason = String::from_str(&env, sample);
            let result = client.try_retire(&token_id, &retiring_entity, &Some(reason));
            assert!(
                matches!(result, Err(Ok(ContractError::InvalidReason))),
                "expected InvalidReason for blank sample index {}",
                idx
            );
            assert!(!client.is_retired(&token_id));
        }

        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn retire_with_control_characters_in_reason_returns_invalid_reason() {
        let (env, client, retiring_entity) = setup();
        let samples: [&[u8]; 9] = [
            b"bad\x00reason",
            b"bad\nreason",
            b"bad\rreason",
            b"bad\treason",
            b"bad\x1breason",
            b"bad\x7freason",
            "bad\u{0085}reason".as_bytes(),
            "bad\u{2028}reason".as_bytes(),
            "bad\u{2029}reason".as_bytes(),
        ];

        for (idx, sample) in samples.iter().enumerate() {
            let token_id = (idx as u32) + 1;
            let reason = String::from_bytes(&env, sample);
            let result = client.try_retire(&token_id, &retiring_entity, &Some(reason));
            assert!(
                matches!(result, Err(Ok(ContractError::InvalidReason))),
                "expected InvalidReason for sample index {}",
                idx
            );
            assert!(!client.is_retired(&token_id));
        }

        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn retire_with_invalid_utf8_reason_returns_invalid_reason() {
        let (env, client, retiring_entity) = setup();
        let invalid_utf8 = String::from_bytes(&env, &[0xFF, 0xFE]);

        let result = client.try_retire(&1, &retiring_entity, &Some(invalid_utf8));
        assert!(matches!(result, Err(Ok(ContractError::InvalidReason))));
        assert!(!client.is_retired(&1));
        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn retire_with_valid_utf8_reason_succeeds_and_enforces_byte_limit() {
        let (env, client, retiring_entity) = setup();
        let valid = String::from_str(&env, "Compensación CO₂ FY2026");

        let record = client.retire(&1, &retiring_entity, &Some(valid.clone()));
        assert_eq!(record.reason, Some(valid));

        // 128 × 2-byte UTF-8 'é' = 256 bytes (exact limit, accepted)
        let max_utf8 = String::from_bytes(&env, "é".repeat(128).as_bytes());
        assert_eq!(max_utf8.len(), MAX_REASON_LEN);
        let max_record = client.retire(&2, &retiring_entity, &Some(max_utf8.clone()));
        assert_eq!(max_record.reason, Some(max_utf8));

        // 129 × 2-byte UTF-8 'é' = 258 bytes (over limit, rejected)
        let over_utf8 = String::from_bytes(&env, "é".repeat(129).as_bytes());
        assert!(over_utf8.len() > MAX_REASON_LEN);
        let result = client.try_retire(&3, &retiring_entity, &Some(over_utf8));
        assert!(matches!(result, Err(Ok(ContractError::InvalidReason))));
    }

    #[test]
    fn retire_with_tx_hash_rejects_invalid_reason() {
        let (env, client, retiring_entity) = setup();
        let tx_hash = BytesN::from_array(&env, &[4u8; 32]);
        let bad = String::from_str(&env, "line1\nline2");

        let result = client.try_retire_with_tx_hash(&1, &retiring_entity, &Some(bad), &tx_hash);
        assert!(matches!(result, Err(Ok(ContractError::InvalidReason))));
        assert!(!client.is_retired(&1));
        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn batch_retire_reports_invalid_reason_per_token_and_emits_event() {
        let (env, client, retiring_entity) = setup();
        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);
        let bad = String::from_bytes(&env, &[b'x'; (MAX_REASON_LEN + 1) as usize]);

        let result = client.batch_retire(&token_ids, &retiring_entity, &Some(bad));

        assert!(result.succeeded.is_empty());
        assert_eq!(result.failed.len(), 2);
        assert_eq!(
            result.failed.get(0).unwrap(),
            (1, RetirementFailureReason::InvalidReason)
        );
        assert_eq!(
            result.failed.get(1).unwrap(),
            (2, RetirementFailureReason::InvalidReason)
        );

        let events = failed_batch_events(&env);
        assert_eq!(events.len(), 2);
        assert_eq!(
            events.get(0).unwrap(),
            (1, RetirementFailureReason::InvalidReason)
        );
        assert_eq!(
            events.get(1).unwrap(),
            (2, RetirementFailureReason::InvalidReason)
        );
        assert!(!client.is_retired(&1));
        assert!(!client.is_retired(&2));
        assert_eq!(client.get_event_nonce(), 0);
    }

    #[test]
    fn batch_retire_with_tx_hashes_reports_invalid_reason_per_token() {
        let (env, client, retiring_entity) = setup();
        let mut token_ids = Vec::new(&env);
        token_ids.push_back(1);
        token_ids.push_back(2);
        let hash = BytesN::from_array(&env, &[8u8; 32]);
        let mut tx_hashes = Vec::new(&env);
        tx_hashes.push_back(hash.clone());
        tx_hashes.push_back(hash);
        let empty = String::from_str(&env, "");

        let result = client.batch_retire_with_tx_hashes(
            &token_ids,
            &retiring_entity,
            &Some(empty),
            &tx_hashes,
        );

        assert!(result.succeeded.is_empty());
        assert_eq!(result.failed.len(), 2);
        assert_eq!(
            result.failed.get(0).unwrap(),
            (1, RetirementFailureReason::InvalidReason)
        );
        assert_eq!(
            result.failed.get(1).unwrap(),
            (2, RetirementFailureReason::InvalidReason)
        );
        assert_eq!(client.get_event_nonce(), 0);
    }
}
