#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, log, Address, Bytes,
    BytesN, Env, String, Vec,
};

/// Storage keys for the contract's persistent data
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// Admin address for configuration management
    Admin,
    /// Trusted relayer service address for root updates
    Updater,
    /// CarbonAsset contract address for minting wrapped tokens
    CarbonAssetContract,
    /// Current epoch counter
    CurrentEpoch,
    /// Merkle root for a specific epoch (epoch_id -> root_hash)
    MerkleRoot(u64),
    /// Proposed, not-yet-finalized root for an epoch
    PendingRoot(u64),
    /// Ledger timestamp at which a root proposal was published
    RootPublishedAt(u64),
    /// Whether an epoch's pending root was frozen by the admin
    FrozenRoot(u64),
    /// Global challenge period in seconds
    ChallengePeriod,
    /// Whether a registry credit has been minted (registry_credit_id -> bool)
    MintedCredit(String),
    /// Whether a registry credit has been retired (registry_credit_id -> bool)
    RetiredCredit(String),
    /// Mint metadata for a registry credit ID.
    BridgedCredit(String),
    /// The number of credits indexed for an epoch.
    EpochCreditCount(u64),
    /// Append-only updater rotation history: Vec<(Address, from_timestamp)>.
    UpdaterHistory,
    /// Address that published the root for an epoch.
    RootPublishedBy(u64),
    /// A bounded page of registry credit IDs for an epoch.
    EpochCreditIndex(u64, u32),
}

/// Credit status enum for leaf node construction
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum CreditStatus {
    Available,
    Retired,
}

/// On-chain details for a credit minted from an epoch's Merkle root.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BridgedCredit {
    pub registry_credit_id: String,
    pub token_id: u32,
    pub epoch_id: u64,
    pub minted_at: u64,
    pub leaf_index: u64,
    pub retired: bool,
}

/// Event emitted when a credit is bridged
#[contractevent]
#[derive(Clone, Debug)]
pub struct CreditBridgedEvent {
    pub registry_credit_id: String,
    pub stellar_token_id: u32,
    pub bridged_by: Address,
    pub epoch_id: u64,
}

/// Event emitted when the updater address is rotated
#[contractevent]
#[derive(Clone, Debug)]
pub struct UpdaterChangedEvent {
    pub previous: Address,
    pub new: Address,
    pub admin: Address,
    pub timestamp: u64,
}

#[contractevent]
#[derive(Clone, Debug)]
pub struct RootUpdatedEvent {
    pub epoch_id: u64,
    pub root_hash: BytesN<32>,
    pub updated_by: Address,
}

/// Event emitted when an updater proposes a root for the challenge period.
#[contractevent]
#[derive(Clone, Debug)]
pub struct RootProposedEvent {
    pub epoch_id: u64,
    pub root_hash: BytesN<32>,
    pub proposed_by: Address,
}

/// Event emitted when the admin discards a pending root proposal.
#[contractevent]
#[derive(Clone, Debug)]
pub struct RootFrozenEvent {
    pub epoch_id: u64,
    pub frozen_by: Address,
}

/// Event emitted when a credit is marked as retired
#[contractevent]
#[derive(Clone, Debug)]
pub struct CreditRetiredEvent {
    pub registry_credit_id: String,
    pub retired_by: Address,
}

/// Contract error codes
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum MerkleBridgeError {
    /// Contract has already been initialized
    AlreadyInitialized = 1,
    /// Contract has not been initialized yet
    NotInitialized = 2,
    /// Caller is not the admin
    NotAdmin = 3,
    /// Caller is not the updater
    NotUpdater = 4,
    /// Invalid epoch ID provided
    InvalidEpochId = 5,
    /// Merkle root not found for the given epoch
    RootNotFound = 6,
    /// Credit has already been minted
    AlreadyMinted = 7,
    /// Credit has been retired and cannot be minted
    CreditRetired = 8,
    /// Invalid Merkle proof
    InvalidProof = 9,
    /// Invalid proof length for the given tree depth
    InvalidProofLength = 10,
    /// CarbonAsset contract not set
    CarbonAssetNotSet = 11,
    /// Epoch must be sequential
    NonSequentialEpoch = 12,
    /// registry_credit_id is too short (minimum 8 characters)
    CreditIdTooShort = 13,
    /// registry_credit_id is too long (maximum 64 characters)
    CreditIdTooLong = 14,
    /// registry_credit_id contains disallowed characters (only A-Z, a-z, 0-9, '-', '_' allowed)
    CreditIdInvalidCharset = 15,
    /// A root proposal has not been finalized yet
    RootNotFinalized = 16,
    /// The root challenge period has not elapsed
    ChallengePeriodNotElapsed = 17,
    /// The pending root has already been frozen
    RootAlreadyFrozen = 18,
    /// The cross-contract call into CarbonAsset::mint failed — the contract
    /// was not deployed, the call trapped, or it returned a non-success
    /// response (#521).
    MintFailed = 19,
    /// The new updater address is the same as the current one (#930)
    NoStateChange = 20,
}

const DEFAULT_CHALLENGE_PERIOD: u64 = 3600;
const EPOCH_INDEX_PAGE_SIZE: u32 = 100;
const MAX_EPOCH_CREDITS_PAGE_LIMIT: u32 = 50;
const PERSISTENT_TTL_BUMP_AMOUNT: u32 = 30 * 17_280;
const PERSISTENT_TTL_THRESHOLD: u32 = PERSISTENT_TTL_BUMP_AMOUNT - 17_280;

// ============ registry_credit_id Validation ============

/// Minimum allowed length for a registry_credit_id.
const CREDIT_ID_MIN_LEN: u32 = 8;
/// Maximum allowed length for a registry_credit_id.
const CREDIT_ID_MAX_LEN: u32 = 64;

/// Validate that a registry_credit_id meets length and charset requirements.
///
/// Rules:
/// - Length: 8–64 characters (inclusive)
/// - Allowed characters: ASCII alphanumeric (`A-Z`, `a-z`, `0-9`), hyphen (`-`), underscore (`_`)
///
/// These constraints ensure unambiguous, unique Merkle leaf construction and
/// compatibility with relayer and off-chain verification tools.
fn validate_registry_credit_id(id: &String) -> Result<(), MerkleBridgeError> {
    let len = id.len();

    if len < CREDIT_ID_MIN_LEN {
        return Err(MerkleBridgeError::CreditIdTooShort);
    }
    if len > CREDIT_ID_MAX_LEN {
        return Err(MerkleBridgeError::CreditIdTooLong);
    }

    let mut buf = [0u8; 64];
    id.copy_into_slice(&mut buf[..len as usize]);

    for &b in buf.iter().take(len as usize) {
        let allowed = matches!(b, b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_');
        if !allowed {
            return Err(MerkleBridgeError::CreditIdInvalidCharset);
        }
    }

    Ok(())
}

/// Typed cross-contract binding for the real CarbonAsset contract (#521).
///
/// `carbon_asset` lives in the separate `carbon-asset-factory` workspace, not
/// this one, so there is no Cargo dependency to add: `contractimport!` only
/// needs the built WASM on disk at compile time (the path below is relative
/// to this crate's own manifest directory) to generate a typed
/// `CarbonAssetClient` and `CarbonAssetMetadata`. Building
/// `carbon-asset-factory`'s WASM is therefore a build-order prerequisite for
/// this crate — see the CI workflow, which builds it before checking this
/// workspace.
mod carbon_asset {
    soroban_sdk::contractimport!(
        file =
            "../../../carbon-asset-factory/target/wasm32-unknown-unknown/release/carbon_asset.wasm"
    );
}

/// The MerkleBridge contract for bridging carbon credits from external registries
#[contract]
pub struct MerkleBridge;

#[contractimpl]
impl MerkleBridge {
    /// Initialize the MerkleBridge contract
    ///
    /// # Arguments
    /// * `env` - The Soroban environment
    /// * `admin` - The admin address for configuration management
    /// * `updater` - The trusted relayer service address
    ///
    /// # Returns
    /// * `Result<(), MerkleBridgeError>` - Success or error
    pub fn initialize(env: Env, admin: Address, updater: Address) -> Result<(), MerkleBridgeError> {
        // Check if already initialized
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(MerkleBridgeError::AlreadyInitialized);
        }

        // Store configuration
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Updater, &updater);
        env.storage().instance().set(&DataKey::CurrentEpoch, &0u64);
        env.storage()
            .instance()
            .set(&DataKey::ChallengePeriod, &DEFAULT_CHALLENGE_PERIOD);

        log!(&env, "MerkleBridge initialized with admin: {}", admin);

        Ok(())
    }

    /// Set the CarbonAsset contract address
    ///
    /// # Arguments
    /// * `env` - The Soroban environment
    /// * `caller` - The caller address (must be admin)
    /// * `carbon_asset_contract` - The CarbonAsset contract address
    ///
    /// # Returns
    /// * `Result<(), MerkleBridgeError>` - Success or error
    pub fn set_carbon_asset_contract(
        env: Env,
        caller: Address,
        carbon_asset_contract: Address,
    ) -> Result<(), MerkleBridgeError> {
        caller.require_auth();
        Self::require_admin(&env, &caller)?;

        env.storage()
            .instance()
            .set(&DataKey::CarbonAssetContract, &carbon_asset_contract);

        log!(
            &env,
            "CarbonAsset contract set to: {}",
            carbon_asset_contract
        );

        Ok(())
    }

    /// Set a new updater address
    ///
    /// # Arguments
    /// * `env` - The Soroban environment
    /// * `caller` - The caller address (must be admin)
    /// * `new_updater` - The new updater address
    ///
    /// # Returns
    /// * `Result<(), MerkleBridgeError>` - Success or error
    pub fn set_updater(
        env: Env,
        caller: Address,
        new_updater: Address,
    ) -> Result<(), MerkleBridgeError> {
        caller.require_auth();
        Self::require_admin(&env, &caller)?;

        let previous: Address = env
            .storage()
            .instance()
            .get(&DataKey::Updater)
            .ok_or(MerkleBridgeError::NotInitialized)?;

        if previous == new_updater {
            return Err(MerkleBridgeError::NoStateChange);
        }

        env.storage()
            .instance()
            .set(&DataKey::Updater, &new_updater);

        // Append history
        let mut hist: Vec<(Address, u64)> = env
            .storage()
            .persistent()
            .get(&DataKey::UpdaterHistory)
            .unwrap_or_else(|| Vec::new(&env));
        if hist.len() >= 100 {
            hist.remove(0);
        }
        hist.push_back((new_updater.clone(), env.ledger().timestamp()));
        env.storage()
            .persistent()
            .set(&DataKey::UpdaterHistory, &hist);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::UpdaterHistory, 100_000, 500_000);

        UpdaterChangedEvent {
            previous,
            new: new_updater,
            admin: caller,
            timestamp: env.ledger().timestamp(),
        }
        .publish(&env);

        Ok(())
    }

    pub fn get_updater_history(env: Env) -> Vec<(Address, u64)> {
        env.storage()
            .persistent()
            .get(&DataKey::UpdaterHistory)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn get_root_publisher(env: Env, epoch_id: u64) -> Option<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::RootPublishedBy(epoch_id))
    }

    /// Set the root challenge period in seconds. Admin-only.
    pub fn set_challenge_period(
        env: Env,
        caller: Address,
        challenge_period: u64,
    ) -> Result<(), MerkleBridgeError> {
        caller.require_auth();
        Self::require_admin(&env, &caller)?;
        env.storage()
            .instance()
            .set(&DataKey::ChallengePeriod, &challenge_period);
        Ok(())
    }

    /// Update the Merkle root for a new epoch
    ///
    /// # Arguments
    /// * `env` - The Soroban environment
    /// * `caller` - The caller address (must be updater)
    /// * `epoch_id` - The epoch identifier (must be sequential)
    /// * `root_hash` - The Merkle root hash
    ///
    /// # Returns
    /// * `Result<(), MerkleBridgeError>` - Success or error
    pub fn update_root(
        env: Env,
        caller: Address,
        epoch_id: u64,
        root_hash: BytesN<32>,
    ) -> Result<(), MerkleBridgeError> {
        caller.require_auth();
        Self::require_updater(&env, &caller)?;

        // Get current epoch and validate sequential increment
        let current_epoch: u64 = env
            .storage()
            .instance()
            .get(&DataKey::CurrentEpoch)
            .ok_or(MerkleBridgeError::NotInitialized)?;

        // Epoch must be exactly current + 1 to ensure sequential ordering
        if epoch_id != current_epoch + 1 {
            return Err(MerkleBridgeError::NonSequentialEpoch);
        }

        if env
            .storage()
            .persistent()
            .has(&DataKey::PendingRoot(epoch_id))
        {
            return Err(MerkleBridgeError::RootNotFinalized);
        }

        // A frozen epoch can be proposed again by the updater. The freeze
        // marker only prevents finalizing the discarded proposal.
        env.storage()
            .persistent()
            .remove(&DataKey::FrozenRoot(epoch_id));

        // Store the proposal and its publication time. CurrentEpoch and the
        // final MerkleRoot remain unchanged until finalize_root succeeds.
        env.storage()
            .persistent()
            .set(&DataKey::PendingRoot(epoch_id), &root_hash);
        let published_at = env.ledger().timestamp();
        env.storage()
            .persistent()
            .set(&DataKey::RootPublishedAt(epoch_id), &published_at);
        let updater_now: Address = env.storage().instance().get(&DataKey::Updater).unwrap();
        env.storage().persistent().set(&DataKey::RootPublishedBy(epoch_id), &updater_now);
        env.storage().persistent().extend_ttl(&DataKey::RootPublishedBy(epoch_id), 100_000, 500_000);

        RootProposedEvent {
            epoch_id,
            root_hash: root_hash.clone(),
            proposed_by: caller.clone(),
        }
        .publish(&env);

        log!(
            &env,
            "Root proposed for epoch {}: {:?}",
            epoch_id,
            root_hash
        );

        Ok(())
    }

    /// Finalize a pending root after its challenge period has elapsed.
    pub fn finalize_root(
        env: Env,
        caller: Address,
        epoch_id: u64,
    ) -> Result<(), MerkleBridgeError> {
        if env
            .storage()
            .persistent()
            .get(&DataKey::FrozenRoot(epoch_id))
            .unwrap_or(false)
        {
            return Err(MerkleBridgeError::RootAlreadyFrozen);
        }
        let root_hash: BytesN<32> = env
            .storage()
            .persistent()
            .get(&DataKey::PendingRoot(epoch_id))
            .ok_or(MerkleBridgeError::RootNotFinalized)?;
        let published_at: u64 = env
            .storage()
            .persistent()
            .get(&DataKey::RootPublishedAt(epoch_id))
            .ok_or(MerkleBridgeError::RootNotFinalized)?;
        let challenge_period: u64 = env
            .storage()
            .instance()
            .get(&DataKey::ChallengePeriod)
            .unwrap_or(DEFAULT_CHALLENGE_PERIOD);
        let ready_at = published_at.saturating_add(challenge_period);
        if env.ledger().timestamp() < ready_at {
            return Err(MerkleBridgeError::ChallengePeriodNotElapsed);
        }

        env.storage()
            .persistent()
            .set(&DataKey::MerkleRoot(epoch_id), &root_hash);
        env.storage()
            .instance()
            .set(&DataKey::CurrentEpoch, &epoch_id);
        env.storage()
            .persistent()
            .remove(&DataKey::PendingRoot(epoch_id));
        env.storage()
            .persistent()
            .remove(&DataKey::RootPublishedAt(epoch_id));

        RootUpdatedEvent {
            epoch_id,
            root_hash,
            updated_by: caller,
        }
        .publish(&env);

        Ok(())
    }

    /// Admin-only cancellation of a pending root proposal.
    pub fn freeze_pending_root(
        env: Env,
        caller: Address,
        epoch_id: u64,
    ) -> Result<(), MerkleBridgeError> {
        caller.require_auth();
        Self::require_admin(&env, &caller)?;
        if env
            .storage()
            .persistent()
            .get(&DataKey::FrozenRoot(epoch_id))
            .unwrap_or(false)
        {
            return Err(MerkleBridgeError::RootAlreadyFrozen);
        }
        if !env
            .storage()
            .persistent()
            .has(&DataKey::PendingRoot(epoch_id))
        {
            return Err(MerkleBridgeError::RootNotFinalized);
        }
        env.storage()
            .persistent()
            .remove(&DataKey::PendingRoot(epoch_id));
        env.storage()
            .persistent()
            .remove(&DataKey::RootPublishedAt(epoch_id));
        env.storage()
            .persistent()
            .set(&DataKey::FrozenRoot(epoch_id), &true);
        RootFrozenEvent {
            epoch_id,
            frozen_by: caller,
        }
        .publish(&env);
        Ok(())
    }

    /// Mint a wrapped token by providing a valid Merkle proof
    ///
    /// # Arguments
    /// * `env` - The Soroban environment
    /// * `caller` - The caller address (any user with valid proof)
    /// * `registry_credit_id` - The unique identifier from the external registry
    /// * `merkle_proof` - The array of sibling hashes for verification
    /// * `leaf_index` - The position of the leaf in the Merkle tree
    /// * `epoch_id` - The epoch identifier for the Merkle root
    ///
    /// # Returns
    /// * `Result<u32, MerkleBridgeError>` - The minted token ID or error
    pub fn mint_wrapped(
        env: Env,
        caller: Address,
        registry_credit_id: String,
        merkle_proof: Vec<BytesN<32>>,
        leaf_index: u64,
        epoch_id: u64,
    ) -> Result<u32, MerkleBridgeError> {
        caller.require_auth();

        // Require carbon asset contract to be configured before mint_wrapped execution (#737).
        // Checked immediately after auth before any validation, root lookup, or state modification.
        let carbon_asset_contract = Self::get_carbon_asset_contract(env.clone())?;

        // Validate registry_credit_id length and charset before any state access
        validate_registry_credit_id(&registry_credit_id)?;

        // Check if credit has already been minted
        if Self::is_credit_minted(&env, &registry_credit_id) {
            return Err(MerkleBridgeError::AlreadyMinted);
        }

        // Check if credit has been retired
        if Self::is_credit_retired(&env, &registry_credit_id) {
            return Err(MerkleBridgeError::CreditRetired);
        }

        // Get the stored Merkle root for the given epoch
        if env
            .storage()
            .persistent()
            .has(&DataKey::PendingRoot(epoch_id))
        {
            return Err(MerkleBridgeError::RootNotFinalized);
        }
        let stored_root: BytesN<32> = env
            .storage()
            .persistent()
            .get(&DataKey::MerkleRoot(epoch_id))
            .ok_or(MerkleBridgeError::RootNotFound)?;

        // Validate proof length is consistent with leaf index
        Self::validate_proof_length(&merkle_proof, leaf_index)?;

        // Reconstruct the leaf node: sha256(registry_credit_id + "AVAILABLE")
        let leaf_hash = Self::compute_leaf_hash(&env, &registry_credit_id, CreditStatus::Available);

        // Verify the Merkle proof
        let computed_root = Self::verify_merkle_proof(&env, leaf_hash, &merkle_proof, leaf_index);

        // Compare computed root with stored root
        if computed_root != stored_root {
            return Err(MerkleBridgeError::InvalidProof);
        }

        // Mint the real, canonical token on the configured CarbonAsset
        // contract (#521, #737). This replaces the old local-only NextTokenId
        // counter, whose value never corresponded to any real, mintable
        // token on carbon_asset.
        let token_id =
            Self::mint_on_carbon_asset(&env, &carbon_asset_contract, &registry_credit_id, &caller)?;

        // Mark credit as minted only after successful cross-contract mint on CarbonAsset (#737).
        // If the cross-contract mint call fails, execution aborts with MintFailed without
        // writing MintedCredit, ensuring is_credit_minted never returns true for a credit that
        // was not actually minted on CarbonAsset.
        env.storage()
            .persistent()
            .set(&DataKey::MintedCredit(registry_credit_id.clone()), &true);

        let bridged_credit = BridgedCredit {
            registry_credit_id: registry_credit_id.clone(),
            token_id,
            epoch_id,
            minted_at: env.ledger().timestamp(),
            leaf_index,
            retired: false,
        };
        let record_key = DataKey::BridgedCredit(registry_credit_id.clone());
        env.storage().persistent().set(&record_key, &bridged_credit);
        Self::extend_persistent_ttl(&env, &record_key);
        Self::append_epoch_credit(&env, epoch_id, registry_credit_id.clone());
        Self::extend_persistent_ttl(&env, &DataKey::MintedCredit(registry_credit_id.clone()));

        // Emit bridged event
        CreditBridgedEvent {
            registry_credit_id: registry_credit_id.clone(),
            stellar_token_id: token_id,
            bridged_by: caller.clone(),
            epoch_id,
        }
        .publish(&env);

        log!(
            &env,
            "Credit {} bridged as token {} by {}",
            registry_credit_id,
            token_id,
            caller
        );

        Ok(token_id)
    }

    /// Mark a registry credit as retired (prevents future minting)
    ///
    /// # Arguments
    /// * `env` - The Soroban environment
    /// * `caller` - The caller address (must be updater)
    /// * `registry_credit_id` - The registry credit ID to mark as retired
    ///
    /// # Returns
    /// * `Result<(), MerkleBridgeError>` - Success or error
    pub fn mark_retired(
        env: Env,
        caller: Address,
        registry_credit_id: String,
    ) -> Result<(), MerkleBridgeError> {
        caller.require_auth();
        Self::require_updater(&env, &caller)?;

        // Validate registry_credit_id length and charset
        validate_registry_credit_id(&registry_credit_id)?;

        // Mark as retired
        env.storage()
            .persistent()
            .set(&DataKey::RetiredCredit(registry_credit_id.clone()), &true);
        let retired_key = DataKey::RetiredCredit(registry_credit_id.clone());
        Self::extend_persistent_ttl(&env, &retired_key);

        let bridged_key = DataKey::BridgedCredit(registry_credit_id.clone());
        if let Some(mut bridged_credit) = env
            .storage()
            .persistent()
            .get::<_, BridgedCredit>(&bridged_key)
        {
            bridged_credit.retired = true;
            env.storage()
                .persistent()
                .set(&bridged_key, &bridged_credit);
            Self::extend_persistent_ttl(&env, &bridged_key);
        }

        // Emit event
        CreditRetiredEvent {
            registry_credit_id: registry_credit_id.clone(),
            retired_by: caller,
        }
        .publish(&env);

        log!(&env, "Credit {} marked as retired", registry_credit_id);

        Ok(())
    }

    // ============ View Functions ============

    /// Get the current epoch
    pub fn get_current_epoch(env: Env) -> Result<u64, MerkleBridgeError> {
        env.storage()
            .instance()
            .get(&DataKey::CurrentEpoch)
            .ok_or(MerkleBridgeError::NotInitialized)
    }

    /// Get the Merkle root for a specific epoch
    pub fn get_root(env: Env, epoch_id: u64) -> Result<BytesN<32>, MerkleBridgeError> {
        env.storage()
            .persistent()
            .get(&DataKey::MerkleRoot(epoch_id))
            .ok_or(MerkleBridgeError::RootNotFound)
    }

    /// Get the pending root and the timestamp at which it was proposed.
    pub fn get_pending_root(env: Env, epoch_id: u64) -> Option<(BytesN<32>, u64)> {
        let root = env
            .storage()
            .persistent()
            .get(&DataKey::PendingRoot(epoch_id))?;
        let published_at = env
            .storage()
            .persistent()
            .get(&DataKey::RootPublishedAt(epoch_id))?;
        Some((root, published_at))
    }

    /// Get the configured root challenge period in seconds.
    pub fn get_challenge_period(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::ChallengePeriod)
            .unwrap_or(DEFAULT_CHALLENGE_PERIOD)
    }

    /// Check if a credit has been minted
    pub fn is_minted(env: Env, registry_credit_id: String) -> bool {
        Self::is_credit_minted(&env, &registry_credit_id)
    }

    /// Check if a credit has been retired
    pub fn is_retired(env: Env, registry_credit_id: String) -> bool {
        Self::is_credit_retired(&env, &registry_credit_id)
    }

    /// Return the number of credits minted from a specific epoch.
    pub fn get_epoch_credit_count(env: Env, epoch_id: u64) -> u32 {
        let key = DataKey::EpochCreditCount(epoch_id);
        if let Some(count) = env.storage().persistent().get(&key) {
            Self::extend_persistent_ttl(&env, &key);
            count
        } else {
            0
        }
    }

    /// Return a bounded page of credits minted from an epoch. `limit` is capped at 50.
    pub fn get_epoch_credits_page(
        env: Env,
        epoch_id: u64,
        offset: u32,
        limit: u32,
    ) -> Vec<BridgedCredit> {
        let mut credits = Vec::new(&env);
        let count_key = DataKey::EpochCreditCount(epoch_id);
        let count: u32 = env.storage().persistent().get(&count_key).unwrap_or(0);
        if count == 0 || limit == 0 || offset >= count {
            return credits;
        }
        Self::extend_persistent_ttl(&env, &count_key);

        let end = offset
            .saturating_add(limit.min(MAX_EPOCH_CREDITS_PAGE_LIMIT))
            .min(count);
        let mut index = offset;
        while index < end {
            let page_number = index / EPOCH_INDEX_PAGE_SIZE;
            let page_start = page_number * EPOCH_INDEX_PAGE_SIZE;
            let page_key = DataKey::EpochCreditIndex(epoch_id, page_number);
            let page: Vec<String> = env
                .storage()
                .persistent()
                .get(&page_key)
                .unwrap_or_else(|| Vec::new(&env));
            if page.is_empty() || index - page_start >= page.len() {
                break;
            }
            Self::extend_persistent_ttl(&env, &page_key);
            let page_end = page_start.saturating_add(page.len()).min(end);
            while index < page_end {
                let credit_id = page.get(index - page_start).unwrap();
                let record_key = DataKey::BridgedCredit(credit_id.clone());
                if let Some(mut credit) = env
                    .storage()
                    .persistent()
                    .get::<_, BridgedCredit>(&record_key)
                {
                    credit.retired |= Self::is_credit_retired(&env, &credit_id);
                    Self::extend_persistent_ttl(&env, &record_key);
                    credits.push_back(credit);
                }
                index += 1;
            }
        }
        credits
    }

    /// Look up the mint metadata for a registry credit ID.
    pub fn get_bridged_credit(env: Env, registry_credit_id: String) -> Option<BridgedCredit> {
        let key = DataKey::BridgedCredit(registry_credit_id.clone());
        let mut credit: BridgedCredit = env.storage().persistent().get(&key)?;
        credit.retired |= Self::is_credit_retired(&env, &registry_credit_id);
        Self::extend_persistent_ttl(&env, &key);
        Some(credit)
    }

    /// Get the admin address
    pub fn get_admin(env: Env) -> Result<Address, MerkleBridgeError> {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(MerkleBridgeError::NotInitialized)
    }

    /// Get the updater address
    pub fn get_updater(env: Env) -> Result<Address, MerkleBridgeError> {
        env.storage()
            .instance()
            .get(&DataKey::Updater)
            .ok_or(MerkleBridgeError::NotInitialized)
    }

    /// Get the CarbonAsset contract address
    pub fn get_carbon_asset_contract(env: Env) -> Result<Address, MerkleBridgeError> {
        env.storage()
            .instance()
            .get(&DataKey::CarbonAssetContract)
            .ok_or(MerkleBridgeError::CarbonAssetNotSet)
    }

    // ============ Internal Helper Functions ============

    /// Invoke the real CarbonAsset contract's `mint` entrypoint (#521).
    ///
    /// `owner` becomes the owner of the newly minted token; this contract's
    /// own address is passed as CarbonAsset's `caller` argument, since
    /// `CarbonAsset::mint` requires its caller to equal its configured
    /// admin — this bridge contract's address must therefore be configured
    /// as that admin out of band, at deployment time. Soroban authorizes a
    /// contract acting as itself within its own outgoing call automatically,
    /// so no explicit signature is required for that argument.
    ///
    /// Metadata fields the bridge doesn't have on hand (vintage, methodology,
    /// geography) are not carried by the external registry's Merkle leaf, so
    /// `registry_credit_id` doubles as `project_id` and its hash stands in
    /// for `geo_hash` — enough to make the mint traceable back to the
    /// bridged credit without inventing data the proof never attested to.
    ///
    /// Uses `try_mint` (not the trapping `mint`) so a missing contract, a
    /// call trap, or a non-success response surfaces as a typed
    /// `MintFailed` instead of aborting this entire invocation — consistent
    /// with the `try_invoke_contract` hardening already applied to
    /// CarbonAsset's own compliance hook.
    fn mint_on_carbon_asset(
        env: &Env,
        carbon_asset_contract: &Address,
        registry_credit_id: &String,
        owner: &Address,
    ) -> Result<u32, MerkleBridgeError> {
        let client = carbon_asset::Client::new(env, carbon_asset_contract);

        let geo_hash: BytesN<32> = env.crypto().sha256(&registry_credit_id.to_bytes()).into();
        let metadata = carbon_asset::CarbonAssetMetadata {
            project_id: registry_credit_id.clone(),
            vintage_year: 1970 + env.ledger().timestamp() / (365 * 24 * 60 * 60),
            methodology_id: 0,
            geo_hash,
            max_supply: None,
        };

        match client.try_mint(&env.current_contract_address(), owner, &metadata) {
            Ok(Ok(token_id)) => Ok(token_id),
            Ok(Err(_)) | Err(_) => Err(MerkleBridgeError::MintFailed),
        }
    }

    /// Require the caller to be the admin
    fn require_admin(env: &Env, caller: &Address) -> Result<(), MerkleBridgeError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(MerkleBridgeError::NotInitialized)?;

        if caller != &admin {
            return Err(MerkleBridgeError::NotAdmin);
        }
        Ok(())
    }

    /// Require the caller to be the updater
    fn require_updater(env: &Env, caller: &Address) -> Result<(), MerkleBridgeError> {
        let updater: Address = env
            .storage()
            .instance()
            .get(&DataKey::Updater)
            .ok_or(MerkleBridgeError::NotInitialized)?;

        if caller != &updater {
            return Err(MerkleBridgeError::NotUpdater);
        }
        Ok(())
    }

    /// Check if a credit has been minted
    fn is_credit_minted(env: &Env, registry_credit_id: &String) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::MintedCredit(registry_credit_id.clone()))
            .unwrap_or(false)
    }

    /// Check if a credit has been retired
    fn is_credit_retired(env: &Env, registry_credit_id: &String) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::RetiredCredit(registry_credit_id.clone()))
            .unwrap_or(false)
    }

    fn append_epoch_credit(env: &Env, epoch_id: u64, registry_credit_id: String) {
        let count_key = DataKey::EpochCreditCount(epoch_id);
        let count: u32 = env.storage().persistent().get(&count_key).unwrap_or(0);
        let page_key = DataKey::EpochCreditIndex(epoch_id, count / EPOCH_INDEX_PAGE_SIZE);
        let mut page: Vec<String> = env
            .storage()
            .persistent()
            .get(&page_key)
            .unwrap_or_else(|| Vec::new(env));
        page.push_back(registry_credit_id);
        env.storage().persistent().set(&page_key, &page);
        env.storage()
            .persistent()
            .set(&count_key, &count.saturating_add(1));
        Self::extend_persistent_ttl(env, &page_key);
        Self::extend_persistent_ttl(env, &count_key);
    }

    fn extend_persistent_ttl(env: &Env, key: &DataKey) {
        env.storage().persistent().extend_ttl(
            key,
            PERSISTENT_TTL_THRESHOLD,
            PERSISTENT_TTL_BUMP_AMOUNT,
        );
    }

    /// Validate that the proof length is consistent with the leaf index
    ///
    /// Under positional verification, a tree of depth `proof_len` can accommodate
    /// at most 2^proof_len leaves indexed from 0 to 2^proof_len - 1.
    /// This bound ensures that `leaf_index < 2^proof_len`, verifying every bit used
    /// to determine traversal direction (left vs. right child) at each level is valid.
    fn validate_proof_length(
        proof: &Vec<BytesN<32>>,
        leaf_index: u64,
    ) -> Result<(), MerkleBridgeError> {
        let proof_len = proof.len() as u64;

        // For a tree with 2^n leaves, the proof length should be n
        // The leaf_index should be less than 2^proof_len
        if proof_len > 0 {
            let max_leaf_index = 1u64 << proof_len;
            if leaf_index >= max_leaf_index {
                return Err(MerkleBridgeError::InvalidProofLength);
            }
        } else if leaf_index > 0 {
            // If proof is empty, leaf_index must be 0 (single leaf tree)
            return Err(MerkleBridgeError::InvalidProofLength);
        }

        // Limit proof depth to 20 levels (supports trees up to ~1 million leaves)
        // This ensures the verification completes within Soroban's CPU limits
        if proof_len > 20 {
            return Err(MerkleBridgeError::InvalidProofLength);
        }

        Ok(())
    }

    /// Compute the leaf hash: sha256(registry_credit_id || status)
    fn compute_leaf_hash(
        env: &Env,
        registry_credit_id: &String,
        status: CreditStatus,
    ) -> BytesN<32> {
        // Convert registry_credit_id to bytes
        let mut data = Bytes::new(env);

        // Append registry credit ID bytes using copy_into_slice
        let id_len = registry_credit_id.len() as usize;
        let mut id_buffer = [0u8; 256]; // Max length buffer
        registry_credit_id.copy_into_slice(&mut id_buffer[..id_len]);
        for &b in id_buffer.iter().take(id_len) {
            data.push_back(b);
        }

        // Append status bytes
        let status_str = match status {
            CreditStatus::Available => "AVAILABLE",
            CreditStatus::Retired => "RETIRED",
        };
        for byte in status_str.as_bytes() {
            data.push_back(*byte);
        }

        // Compute SHA-256 hash and convert to BytesN
        env.crypto().sha256(&data).into()
    }

    /// Verify a Merkle proof and return the computed root using positional verification.
    ///
    /// The caller-supplied `leaf_index` determines the left/right concatenation order
    /// at each level of the tree:
    /// - At level `i`, bit 0 of the current index (`(index & 1) == 0`) indicates `current_hash`
    ///   is the left child and `sibling` is the right child: `hash(current_hash || sibling)`.
    /// - If bit 0 is 1 (`(index & 1) == 1`), `current_hash` is the right child and `sibling`
    ///   is the left child: `hash(sibling || current_hash)`.
    ///
    /// After each level, `index` is right-shifted by 1 (`index >>= 1`) to advance to the next level's bit.
    /// This establishes a cryptographic binding between the leaf's exact tree position (`leaf_index`)
    /// and the proof path.
    fn verify_merkle_proof(
        env: &Env,
        leaf_hash: BytesN<32>,
        proof: &Vec<BytesN<32>>,
        leaf_index: u64,
    ) -> BytesN<32> {
        let mut current_hash = leaf_hash;
        let mut index = leaf_index;

        for i in 0..proof.len() {
            let sibling = proof.get(i).unwrap();

            // At tree level i, bit 0 of index indicates left/right position:
            // 0 => current_hash is left child, sibling is right child
            // 1 => sibling is left child, current_hash is right child
            let combined = if (index & 1) == 0 {
                Self::concat_hashes(env, &current_hash, &sibling)
            } else {
                Self::concat_hashes(env, &sibling, &current_hash)
            };

            current_hash = env.crypto().sha256(&combined).into();
            index >>= 1;
        }

        current_hash
    }

    /// Concatenate two hashes
    fn concat_hashes(env: &Env, a: &BytesN<32>, b: &BytesN<32>) -> Bytes {
        let mut result = Bytes::new(env);

        // Append first hash
        for i in 0..32u32 {
            result.push_back(a.get(i).unwrap_or(0));
        }

        // Append second hash
        for i in 0..32u32 {
            result.push_back(b.get(i).unwrap_or(0));
        }

        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        testutils::Address as _, testutils::Events as _, testutils::Ledger as _, Bytes, Env, Map,
        Symbol, TryFromVal, Val,
    };

    fn find_credit_bridged_event(env: &Env) -> Option<(String, u32, Address, u64)> {
        for event in env.events().all().iter() {
            let (_, topics, data) = event;
            if !topics.is_empty() {
                if let Ok(topic_sym) = Symbol::try_from_val(env, &topics.get(0).unwrap()) {
                    if topic_sym == Symbol::new(env, "credit_bridged_event") {
                        if let Ok(map) = Map::<Symbol, Val>::try_from_val(env, &data) {
                            let reg_id: String = String::try_from_val(
                                env,
                                &map.get(Symbol::new(env, "registry_credit_id"))?,
                            )
                            .ok()?;
                            let token_id: u32 = u32::try_from_val(
                                env,
                                &map.get(Symbol::new(env, "stellar_token_id"))?,
                            )
                            .ok()?;
                            let bridged_by: Address = Address::try_from_val(
                                env,
                                &map.get(Symbol::new(env, "bridged_by"))?,
                            )
                            .ok()?;
                            let epoch_id: u64 =
                                u64::try_from_val(env, &map.get(Symbol::new(env, "epoch_id"))?)
                                    .ok()?;
                            return Some((reg_id, token_id, bridged_by, epoch_id));
                        }
                    }
                }
            }
        }
        None
    }

    fn setup_env() -> (Env, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let updater = Address::generate(&env);
        (env, admin, updater)
    }

    fn create_contract(env: &Env) -> Address {
        env.register(MerkleBridge, ())
    }

    /// Deploy a CarbonAsset contract configured so `bridge_id` (the
    /// MerkleBridge instance under test) is its admin, and wire it into the
    /// bridge — mint_wrapped now performs a real cross-contract mint (#521),
    /// so every test exercising it needs somewhere real to mint to.
    fn wire_carbon_asset(
        env: &Env,
        bridge_client: &MerkleBridgeClient,
        bridge_admin: &Address,
        bridge_id: &Address,
    ) {
        let carbon_asset_id = env.register(carbon_asset::WASM, ());
        let carbon_asset_client = carbon_asset::Client::new(env, &carbon_asset_id);
        let retirement_tracker = Address::generate(env);
        carbon_asset_client.initialize(
            bridge_id,
            &String::from_str(env, "Bridged Carbon Credit"),
            &String::from_str(env, "BCC"),
            &retirement_tracker,
            &String::from_str(env, "US"),
        );
        bridge_client.set_carbon_asset_contract(bridge_admin, &carbon_asset_id);
    }

    fn finalize_root(env: &Env, client: &MerkleBridgeClient, finalizer: &Address, epoch_id: u64) {
        env.ledger()
            .set_timestamp(DEFAULT_CHALLENGE_PERIOD.saturating_mul(epoch_id));
        client.finalize_root(finalizer, &epoch_id);
    }

    /// Helper to compute a leaf hash for testing
    fn compute_test_leaf_hash(env: &Env, registry_id: &str) -> BytesN<32> {
        let mut data = Bytes::new(env);
        for byte in registry_id.as_bytes() {
            data.push_back(*byte);
        }
        for byte in "AVAILABLE".as_bytes() {
            data.push_back(*byte);
        }
        env.crypto().sha256(&data).into()
    }

    /// Helper to compute the hash of two concatenated values in positional order (left || right)
    fn hash_pair(env: &Env, left: &BytesN<32>, right: &BytesN<32>) -> BytesN<32> {
        let mut data = Bytes::new(env);

        for i in 0..32u32 {
            data.push_back(left.get(i).unwrap_or(0));
        }
        for i in 0..32u32 {
            data.push_back(right.get(i).unwrap_or(0));
        }
        env.crypto().sha256(&data).into()
    }

    #[test]
    fn test_initialize() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        // Initialize should succeed
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Verify state
        assert_eq!(client.get_admin(), admin);
        assert_eq!(client.get_updater(), updater);
        assert_eq!(client.get_current_epoch(), 0);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #1)")]
    fn test_initialize_twice_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);
        client.initialize(&admin, &updater); // Should panic
    }

    #[test]
    fn test_set_updater() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let new_updater = Address::generate(&env);
        client.set_updater(&admin, &new_updater);

        assert_eq!(client.get_updater(), new_updater);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #3)")]
    fn test_set_updater_not_admin_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let not_admin = Address::generate(&env);
        let new_updater = Address::generate(&env);
        client.set_updater(&not_admin, &new_updater); // Should panic
    }

    #[test]
    fn test_update_root() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Create a mock root hash
        let root_hash = BytesN::from_array(&env, &[1u8; 32]);

        // Update root for epoch 1
        client.update_root(&updater, &1, &root_hash);
        assert_eq!(client.get_current_epoch(), 0);
        assert_eq!(client.get_pending_root(&1), Some((root_hash.clone(), 0)));
        finalize_root(&env, &client, &admin, 1);

        assert_eq!(client.get_current_epoch(), 1);
        assert_eq!(client.get_root(&1), root_hash);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #17)")]
    fn test_finalize_root_before_challenge_period_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let root_hash = BytesN::from_array(&env, &[1u8; 32]);
        client.update_root(&updater, &1, &root_hash);
        client.finalize_root(&admin, &1);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #16)")]
    fn test_mint_pending_root_fails_until_finalized() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let registry_id = String::from_str(&env, "VER-123-ABC-456");
        let root_hash = compute_test_leaf_hash(&env, "VER-123-ABC-456");
        client.update_root(&updater, &1, &root_hash);
        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        client.mint_wrapped(&user, &registry_id, &proof, &0, &1);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #18)")]
    fn test_freeze_pending_root_prevents_finalize() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let root_hash = BytesN::from_array(&env, &[1u8; 32]);
        client.update_root(&updater, &1, &root_hash);
        client.freeze_pending_root(&admin, &1);
        env.ledger().set_timestamp(DEFAULT_CHALLENGE_PERIOD);
        client.finalize_root(&admin, &1);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #12)")]
    fn test_update_root_non_sequential_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let root_hash = BytesN::from_array(&env, &[1u8; 32]);

        // Try to update root for epoch 5 (should be 1)
        client.update_root(&updater, &5, &root_hash); // Should panic
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #4)")]
    fn test_update_root_not_updater_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let not_updater = Address::generate(&env);
        let root_hash = BytesN::from_array(&env, &[1u8; 32]);

        client.update_root(&not_updater, &1, &root_hash); // Should panic
    }

    #[test]
    fn test_mint_wrapped_single_leaf() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Create a single-leaf Merkle tree
        let registry_id = String::from_str(&env, "VER-123-ABC-456");
        let leaf_hash = compute_test_leaf_hash(&env, "VER-123-ABC-456");

        // For a single leaf tree, the root is the leaf hash itself
        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        // Mint with empty proof (single leaf)
        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);

        let token_id = client.mint_wrapped(&user, &registry_id, &proof, &0, &1);
        assert_eq!(token_id, 1);

        // Verify credit is marked as minted
        assert!(client.is_minted(&registry_id));
    }

    // ── Real CarbonAsset mint integration (#521, #737) ──────────────────────

    #[test]
    fn test_mint_wrapped_mints_a_real_carbon_asset_token() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let registry_id = String::from_str(&env, "VER-521-REAL-001");
        let leaf_hash = compute_test_leaf_hash(&env, "VER-521-REAL-001");
        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        let token_id = client.mint_wrapped(&user, &registry_id, &proof, &0, &1);

        // Capture and assert CreditBridgedEvent immediately after mint_wrapped
        // before any subsequent contract calls clear the event buffer (#737).
        let (event_reg_id, event_token_id, event_bridged_by, event_epoch) =
            find_credit_bridged_event(&env).expect("CreditBridgedEvent must be emitted");
        assert_eq!(event_reg_id, registry_id);
        assert_eq!(event_token_id, token_id);
        assert_eq!(event_bridged_by, user);
        assert_eq!(event_epoch, 1);

        // The returned token_id, and the one in CreditBridgedEvent, must be a
        // real, owned token on the configured CarbonAsset contract — not a
        // disconnected local counter value.
        let carbon_asset_id = client.get_carbon_asset_contract();
        let carbon_asset_client = carbon_asset::Client::new(&env, &carbon_asset_id);
        assert_eq!(carbon_asset_client.owner_of(&token_id), user);
        assert_eq!(token_id, 1);
        assert!(client.is_minted(&registry_id));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #11)")]
    fn test_mint_wrapped_without_carbon_asset_configured_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        // Deliberately skip wire_carbon_asset: CarbonAssetContract is unset.

        let registry_id = String::from_str(&env, "VER-521-UNSET-001");
        let leaf_hash = compute_test_leaf_hash(&env, "VER-521-UNSET-001");
        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        client.mint_wrapped(&user, &registry_id, &proof, &0, &1); // Should panic: CarbonAssetNotSet
    }

    #[test]
    fn test_mint_wrapped_without_carbon_asset_rejects_and_writes_no_minted_flag() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        // Deliberately skip wire_carbon_asset: CarbonAssetContract is unset.

        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        let registry_id = String::from_str(&env, "VER-737-UNSET-001");

        // Fails with CarbonAssetNotSet even without root/epoch setup (#737)
        let res = client.try_mint_wrapped(&user, &registry_id, &proof, &0, &1);
        assert_eq!(res, Err(Ok(MerkleBridgeError::CarbonAssetNotSet)));
        assert!(!client.is_minted(&registry_id));

        // Even with an invalid registry credit id (e.g. too short), CarbonAssetNotSet
        // is returned first before any validation or state access occurs.
        let short_id = String::from_str(&env, "SHORT");
        let res_short = client.try_mint_wrapped(&user, &short_id, &proof, &0, &1);
        assert_eq!(res_short, Err(Ok(MerkleBridgeError::CarbonAssetNotSet)));
        assert!(!client.is_minted(&short_id));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #19)")]
    fn test_mint_wrapped_propagates_carbon_asset_mint_failure() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Freeze minting on the CarbonAsset side so the cross-contract mint
        // call fails there — merkle_bridge must surface this as a typed
        // MintFailed rather than letting the trap propagate unguarded.
        let carbon_asset_id = client.get_carbon_asset_contract();
        let carbon_asset_client = carbon_asset::Client::new(&env, &carbon_asset_id);
        carbon_asset_client.freeze_minting(&contract_id);

        let registry_id = String::from_str(&env, "VER-521-FAIL-001");
        let leaf_hash = compute_test_leaf_hash(&env, "VER-521-FAIL-001");
        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        client.mint_wrapped(&user, &registry_id, &proof, &0, &1); // Should panic: MintFailed
    }

    #[test]
    fn test_mint_wrapped_failing_mint_does_not_set_minted_credit_flag() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Freeze minting on the CarbonAsset side so the cross-contract mint call fails
        let carbon_asset_id = client.get_carbon_asset_contract();
        let carbon_asset_client = carbon_asset::Client::new(&env, &carbon_asset_id);
        carbon_asset_client.freeze_minting(&contract_id);

        let registry_id = String::from_str(&env, "VER-737-FAIL-001");
        let leaf_hash = compute_test_leaf_hash(&env, "VER-737-FAIL-001");
        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);

        let res = client.try_mint_wrapped(&user, &registry_id, &proof, &0, &1);
        assert_eq!(res, Err(Ok(MerkleBridgeError::MintFailed)));

        // Failure-handling policy (#737): MintedCredit flag must NOT be set,
        // so is_credit_minted returns false for a credit that was never actually minted on CarbonAsset.
        assert!(!client.is_minted(&registry_id));

        // Verify no CreditBridgedEvent was emitted for this failed mint
        assert!(find_credit_bridged_event(&env).is_none());
    }

    #[test]
    fn test_mint_wrapped_with_proof() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Create a 2-leaf Merkle tree
        let registry_id_1 = "VER-123-ABC-456";
        let registry_id_2 = "VER-789-DEF-012";

        let leaf_1 = compute_test_leaf_hash(&env, registry_id_1);
        let leaf_2 = compute_test_leaf_hash(&env, registry_id_2);

        // Compute root
        let root = hash_pair(&env, &leaf_1, &leaf_2);

        client.update_root(&updater, &1, &root);
        finalize_root(&env, &client, &admin, 1);

        // Mint first credit with proof containing second leaf
        let user = Address::generate(&env);
        let mut proof: Vec<BytesN<32>> = Vec::new(&env);
        proof.push_back(leaf_2.clone());

        let registry_id = String::from_str(&env, registry_id_1);
        let token_id = client.mint_wrapped(&user, &registry_id, &proof, &0, &1);
        assert_eq!(token_id, 1);

        // Mint second credit
        let mut proof_2: Vec<BytesN<32>> = Vec::new(&env);
        proof_2.push_back(leaf_1.clone());

        let registry_id_2_str = String::from_str(&env, registry_id_2);
        let token_id_2 = client.mint_wrapped(&user, &registry_id_2_str, &proof_2, &1, &1);
        assert_eq!(token_id_2, 2);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #7)")]
    fn test_mint_wrapped_already_minted_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let registry_id = String::from_str(&env, "VER-123-ABC-456");
        let leaf_hash = compute_test_leaf_hash(&env, "VER-123-ABC-456");

        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);

        // First mint succeeds
        client.mint_wrapped(&user, &registry_id, &proof, &0, &1);

        // Second mint fails
        client.mint_wrapped(&user, &registry_id, &proof, &0, &1); // Should panic
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #9)")]
    fn test_mint_wrapped_invalid_proof_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Create a leaf hash for a different credit
        let leaf_hash = compute_test_leaf_hash(&env, "VER-DIFFERENT-ID");
        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        // Try to mint with wrong registry ID
        let user = Address::generate(&env);
        let registry_id = String::from_str(&env, "VER-123-ABC-456");
        let proof: Vec<BytesN<32>> = Vec::new(&env);

        client.mint_wrapped(&user, &registry_id, &proof, &0, &1); // Should panic
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #9)")]
    fn test_mint_wrapped_with_incorrect_leaf_index_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let registry_id_1 = "VER-123-ABC-456";
        let registry_id_2 = "VER-789-DEF-012";

        let leaf_1 = compute_test_leaf_hash(&env, registry_id_1);
        let leaf_2 = compute_test_leaf_hash(&env, registry_id_2);

        // Tree root has leaf_1 at position 0 (left) and leaf_2 at position 1 (right)
        let root = hash_pair(&env, &leaf_1, &leaf_2);

        client.update_root(&updater, &1, &root);
        finalize_root(&env, &client, &admin, 1);

        let user = Address::generate(&env);
        let mut proof: Vec<BytesN<32>> = Vec::new(&env);
        proof.push_back(leaf_2.clone());

        let registry_id = String::from_str(&env, registry_id_1);

        // Submitting with leaf_index = 1 when the leaf was placed at index 0
        // causes positional verification to treat leaf_1 as the right child and leaf_2 as left child:
        // computed_root = hash(leaf_2 || leaf_1) != stored_root = hash(leaf_1 || leaf_2)
        // Must fail with InvalidProof (#9).
        client.mint_wrapped(&user, &registry_id, &proof, &1, &1);
    }

    #[test]
    fn test_positional_proof_ordering_verification() {
        let (env, _admin, _updater) = setup_env();

        let leaf_0 = compute_test_leaf_hash(&env, "VER-0001");
        let leaf_1 = compute_test_leaf_hash(&env, "VER-0002");

        let root = hash_pair(&env, &leaf_0, &leaf_1);

        // Proof for leaf_0 is sibling leaf_1
        let mut proof_0 = Vec::new(&env);
        proof_0.push_back(leaf_1.clone());

        // With correct leaf_index = 0 (left child), computed root matches expected root
        let computed_root_0 = MerkleBridge::verify_merkle_proof(&env, leaf_0.clone(), &proof_0, 0);
        assert_eq!(computed_root_0, root);

        // With wrong leaf_index = 1 (right child), concatenation order is inverted (leaf_1 || leaf_0)
        let computed_root_wrong_idx =
            MerkleBridge::verify_merkle_proof(&env, leaf_0.clone(), &proof_0, 1);
        assert_ne!(computed_root_wrong_idx, root);

        // Proof for leaf_1 is sibling leaf_0
        let mut proof_1 = Vec::new(&env);
        proof_1.push_back(leaf_0.clone());

        // With correct leaf_index = 1 (right child), computed root matches expected root
        let computed_root_1 = MerkleBridge::verify_merkle_proof(&env, leaf_1.clone(), &proof_1, 1);
        assert_eq!(computed_root_1, root);

        // With wrong leaf_index = 0 (left child), concatenation order is inverted (leaf_1 || leaf_0)
        let computed_root_1_wrong = MerkleBridge::verify_merkle_proof(&env, leaf_1, &proof_1, 0);
        assert_ne!(computed_root_1_wrong, root);
    }

    #[test]
    fn test_mark_retired() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let registry_id = String::from_str(&env, "VER-123-ABC-456");

        // Mark as retired
        client.mark_retired(&updater, &registry_id);

        assert!(client.is_retired(&registry_id));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #8)")]
    fn test_mint_retired_credit_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let registry_id = String::from_str(&env, "VER-123-ABC-456");
        let leaf_hash = compute_test_leaf_hash(&env, "VER-123-ABC-456");

        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        // Mark as retired first
        client.mark_retired(&updater, &registry_id);

        // Try to mint
        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);

        client.mint_wrapped(&user, &registry_id, &proof, &0, &1); // Should panic
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #6)")]
    fn test_mint_wrapped_root_not_found_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let user = Address::generate(&env);
        let registry_id = String::from_str(&env, "VER-123-ABC-456");
        let proof: Vec<BytesN<32>> = Vec::new(&env);

        // No root has been set, should fail
        client.mint_wrapped(&user, &registry_id, &proof, &0, &1); // Should panic
    }

    #[test]
    fn test_set_carbon_asset_contract() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let carbon_asset_contract = Address::generate(&env);
        client.set_carbon_asset_contract(&admin, &carbon_asset_contract);

        assert_eq!(client.get_carbon_asset_contract(), carbon_asset_contract);
    }

    #[test]
    fn test_four_leaf_merkle_tree() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Create 4-leaf tree
        let ids = ["VER-0001", "VER-0002", "VER-0003", "VER-0004"];
        let leaves: [BytesN<32>; 4] = [
            compute_test_leaf_hash(&env, ids[0]),
            compute_test_leaf_hash(&env, ids[1]),
            compute_test_leaf_hash(&env, ids[2]),
            compute_test_leaf_hash(&env, ids[3]),
        ];

        // Level 1: hash pairs
        let node_01 = hash_pair(&env, &leaves[0], &leaves[1]);
        let node_23 = hash_pair(&env, &leaves[2], &leaves[3]);

        // Root
        let root = hash_pair(&env, &node_01, &node_23);

        client.update_root(&updater, &1, &root);
        finalize_root(&env, &client, &admin, 1);

        // Mint VER-001 (index 0)
        // Proof: [leaf[1], node_23]
        let user = Address::generate(&env);
        let mut proof: Vec<BytesN<32>> = Vec::new(&env);
        proof.push_back(leaves[1].clone());
        proof.push_back(node_23.clone());

        let registry_id = String::from_str(&env, ids[0]);
        let token_id = client.mint_wrapped(&user, &registry_id, &proof, &0, &1);
        assert_eq!(token_id, 1);

        // Mint VER-003 (index 2)
        // Proof: [leaf[3], node_01]
        let mut proof_3: Vec<BytesN<32>> = Vec::new(&env);
        proof_3.push_back(leaves[3].clone());
        proof_3.push_back(node_01.clone());

        let registry_id_3 = String::from_str(&env, ids[2]);
        let token_id_3 = client.mint_wrapped(&user, &registry_id_3, &proof_3, &2, &1);
        assert_eq!(token_id_3, 2);
    }

    #[test]
    fn test_multiple_epochs() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Update roots for multiple epochs
        let root_1 = compute_test_leaf_hash(&env, "EPOCH1-VER-001");
        let root_2 = compute_test_leaf_hash(&env, "EPOCH2-VER-002");
        let root_3 = compute_test_leaf_hash(&env, "EPOCH3-VER-003");

        client.update_root(&updater, &1, &root_1);
        finalize_root(&env, &client, &admin, 1);
        client.update_root(&updater, &2, &root_2);
        finalize_root(&env, &client, &admin, 2);
        client.update_root(&updater, &3, &root_3);
        finalize_root(&env, &client, &admin, 3);

        assert_eq!(client.get_current_epoch(), 3);
        assert_eq!(client.get_root(&1), root_1);
        assert_eq!(client.get_root(&2), root_2);
        assert_eq!(client.get_root(&3), root_3);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #10)")]
    fn test_invalid_proof_length_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);

        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let leaf_hash = compute_test_leaf_hash(&env, "VER-1234A");
        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        // Try to mint with leaf_index too large for proof length
        let user = Address::generate(&env);
        let registry_id = String::from_str(&env, "VER-1234A");
        let proof: Vec<BytesN<32>> = Vec::new(&env);

        // leaf_index = 1 but proof is empty (only supports index 0)
        client.mint_wrapped(&user, &registry_id, &proof, &1, &1); // Should panic
    }

    // ============ registry_credit_id Validation Tests ============

    #[test]
    #[should_panic(expected = "Error(Contract, #13)")]
    fn test_mint_credit_id_too_short_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let user = Address::generate(&env);
        // 5 chars — below minimum of 8
        let short_id = String::from_str(&env, "VER-1");
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        client.mint_wrapped(&user, &short_id, &proof, &0, &1);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #14)")]
    fn test_mint_credit_id_too_long_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let user = Address::generate(&env);
        // 65 chars — above maximum of 64
        let long_id = String::from_str(
            &env,
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA-X",
        );
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        client.mint_wrapped(&user, &long_id, &proof, &0, &1);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #15)")]
    fn test_mint_credit_id_invalid_charset_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let user = Address::generate(&env);
        // Contains space — not in allowed charset
        let bad_id = String::from_str(&env, "VER 123 ABC");
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        client.mint_wrapped(&user, &bad_id, &proof, &0, &1);
    }

    #[test]
    fn test_mint_valid_credit_id_succeeds() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Valid ID: alphanumeric + hyphens + underscores, 8–64 chars
        let registry_id = String::from_str(&env, "VER-123-ABC-456");
        let leaf_hash = compute_test_leaf_hash(&env, "VER-123-ABC-456");
        client.update_root(&updater, &1, &leaf_hash);
        finalize_root(&env, &client, &admin, 1);

        let user = Address::generate(&env);
        let proof: Vec<BytesN<32>> = Vec::new(&env);
        let token_id = client.mint_wrapped(&user, &registry_id, &proof, &0, &1);
        assert_eq!(token_id, 1);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #15)")]
    fn test_mark_retired_invalid_charset_fails() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        // Contains dot — not in allowed charset
        let bad_id = String::from_str(&env, "VER.123.ABC.456");
        client.mark_retired(&updater, &bad_id);
    }

    #[test]
    fn test_epoch_credit_queries_include_mint_mapping_and_retirement() {
        let (env, admin, updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);

        let user = Address::generate(&env);
        let first_id = String::from_str(&env, "VER-EPOCH-001");
        let first_root = compute_test_leaf_hash(&env, "VER-EPOCH-001");
        client.update_root(&updater, &1, &first_root);
        finalize_root(&env, &client, &admin, 1);
        let first_token = client.mint_wrapped(&user, &first_id, &Vec::new(&env), &0, &1);

        assert_eq!(client.get_epoch_credit_count(&1), 1);
        assert_eq!(client.get_epoch_credit_count(&2), 0);
        let first_page = client.get_epoch_credits_page(&1, &0, &50);
        assert_eq!(first_page.len(), 1);
        assert_eq!(first_page.get(0).unwrap().token_id, first_token);
        assert_eq!(first_page.get(0).unwrap().leaf_index, 0);

        let first_record = client.get_bridged_credit(&first_id).unwrap();
        assert_eq!(first_record.epoch_id, 1);
        assert_eq!(first_record.token_id, first_token);
        assert!(!first_record.retired);

        client.mark_retired(&updater, &first_id);
        assert!(client.get_bridged_credit(&first_id).unwrap().retired);
        assert!(
            client
                .get_epoch_credits_page(&1, &0, &50)
                .get(0)
                .unwrap()
                .retired
        );

        let second_id = String::from_str(&env, "VER-EPOCH-002");
        let second_root = compute_test_leaf_hash(&env, "VER-EPOCH-002");
        client.update_root(&updater, &2, &second_root);
        finalize_root(&env, &client, &admin, 2);
        let second_token = client.mint_wrapped(&user, &second_id, &Vec::new(&env), &0, &2);

        assert_eq!(client.get_epoch_credit_count(&1), 1);
        assert_eq!(client.get_epoch_credit_count(&2), 1);
        assert_eq!(
            client.get_bridged_credit(&second_id).unwrap().token_id,
            second_token
        );
    }

    #[test]
    fn test_epoch_credit_pagination_caps_limit_and_crosses_index_pages() {
        let (env, admin, _updater) = setup_env();
        let contract_id = create_contract(&env);
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &_updater);

        let credit_id = String::from_str(&env, "VER-PAGE-001");
        let record = BridgedCredit {
            registry_credit_id: credit_id.clone(),
            token_id: 1,
            epoch_id: 9,
            minted_at: 123,
            leaf_index: 0,
            retired: false,
        };
        env.as_contract(&contract_id, || {
            env.storage()
                .persistent()
                .set(&DataKey::BridgedCredit(credit_id.clone()), &record);
            for page_number in 0..2u32 {
                let page_start = page_number * EPOCH_INDEX_PAGE_SIZE;
                let page_end = (page_start + EPOCH_INDEX_PAGE_SIZE).min(105);
                let mut page = Vec::new(&env);
                for _ in page_start..page_end {
                    page.push_back(credit_id.clone());
                }
                env.storage()
                    .persistent()
                    .set(&DataKey::EpochCreditIndex(9, page_number), &page);
            }
            env.storage()
                .persistent()
                .set(&DataKey::EpochCreditCount(9), &105u32);
        });

        assert_eq!(client.get_epoch_credit_count(&9), 105);
        assert_eq!(client.get_epoch_credits_page(&9, &0, &u32::MAX).len(), 50);
        assert_eq!(client.get_epoch_credits_page(&9, &95, &50).len(), 10);
        assert_eq!(client.get_epoch_credits_page(&9, &99, &3).len(), 3);
        assert!(client.get_epoch_credits_page(&9, &105, &50).is_empty());
    }
}

// PERFORMANCE & BUDGET BENCHMARKS MODULE
#[cfg(test)]
mod benchmarks {
    use super::*;
    use soroban_sdk::{
        testutils::Address as _, testutils::Ledger as _, Address, BytesN, Env, String, Vec,
    };

    fn setup_bench_env() -> (Env, Address, Address, MerkleBridgeClient<'static>) {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let updater = Address::generate(&env);
        let contract_id = env.register(MerkleBridge, ());
        let client = MerkleBridgeClient::new(&env, &contract_id);
        client.initialize(&admin, &updater);
        wire_carbon_asset(&env, &client, &admin, &contract_id);
        (env, admin, updater, client)
    }

    /// See the identical helper in `mod tests` — mint_wrapped now performs a
    /// real cross-contract mint (#521), so benchmark runs need somewhere
    /// real to mint to as well.
    fn wire_carbon_asset(
        env: &Env,
        bridge_client: &MerkleBridgeClient,
        bridge_admin: &Address,
        bridge_id: &Address,
    ) {
        let carbon_asset_id = env.register(carbon_asset::WASM, ());
        let carbon_asset_client = carbon_asset::Client::new(env, &carbon_asset_id);
        let retirement_tracker = Address::generate(env);
        carbon_asset_client.initialize(
            bridge_id,
            &String::from_str(env, "Bridged Carbon Credit"),
            &String::from_str(env, "BCC"),
            &retirement_tracker,
            &String::from_str(env, "US"),
        );
        bridge_client.set_carbon_asset_contract(bridge_admin, &carbon_asset_id);
    }

    fn finalize_root(env: &Env, client: &MerkleBridgeClient, finalizer: &Address, epoch_id: u64) {
        env.ledger()
            .set_timestamp(DEFAULT_CHALLENGE_PERIOD.saturating_mul(epoch_id));
        client.finalize_root(finalizer, &epoch_id);
    }

    fn generate_deterministic_sibling(env: &Env, seed: u8) -> BytesN<32> {
        let mut buffer = [0u8; 32];
        buffer[0] = seed;
        BytesN::from_array(env, &buffer)
    }

    // Call contract-level implementation to pair left/right structural branches
    fn contract_hash_pair(env: &Env, left: &BytesN<32>, right: &BytesN<32>) -> BytesN<32> {
        let mut combined = [0u8; 64];
        combined[..32].copy_from_slice(&left.to_array());
        combined[32..].copy_from_slice(&right.to_array());
        env.crypto()
            .sha256(&soroban_sdk::Bytes::from_slice(env, &combined))
            .into()
    }

    #[test]
    fn benchmark_proof_depths_and_budgets() {
        let (env, _, updater, client) = setup_bench_env();
        let depths = [1, 5, 10, 15, 20];

        extern crate std;
        std::println!("\n=== MERKLE BRIDGE PERFORMANCE BENCHMARKS (WORST-CASE) ===");
        std::println!("---------------------------------------------------------");
        std::println!("Depth | CPU Instructions Used | Budget % Spent ");
        std::println!("---------------------------------------------------------");

        let mut current_epoch = 0u64;

        for &depth in depths.iter() {
            current_epoch += 1;
            let user = Address::generate(&env);

            // Build a standard 15-character compliant asset registry identifier
            let mut id_raw = [0u8; 15];
            id_raw[..11].copy_from_slice(b"VER-BENCH-D");
            id_raw[11..13].copy_from_slice(&[48 + (depth as u8 / 10), 48 + (depth as u8 % 10)]);
            id_raw[13..15].copy_from_slice(b"XY");
            let registry_id_str = core::str::from_utf8(&id_raw).unwrap();
            let registry_id = String::from_str(&env, registry_id_str);

            // Generate the precise contract structural layout leaf hash
            let leaf_hash =
                MerkleBridge::compute_leaf_hash(&env, &registry_id, CreditStatus::Available);

            let mut current_working_hash = leaf_hash.clone();
            let mut proof_path = Vec::new(&env);

            // Using leaf index 0 means current_working_hash is ALWAYS Left, sibling is ALWAYS Right
            let target_leaf_index = 0u64;

            for i in 0..depth {
                let sibling = generate_deterministic_sibling(&env, (i + 1) as u8);
                proof_path.push_back(sibling.clone());

                // Reconstruct the structural parent level explicitly
                current_working_hash = contract_hash_pair(&env, &current_working_hash, &sibling);
            }

            client.update_root(&updater, &current_epoch, &current_working_hash);
            finalize_root(&env, &client, &updater, current_epoch);

            env.cost_estimate().budget().reset_default();

            client.mint_wrapped(
                &user,
                &registry_id,
                &proof_path,
                &target_leaf_index,
                &current_epoch,
            );

            let cpu_spent = env.cost_estimate().budget().cpu_instruction_cost();
            let percentage = (cpu_spent as f64 / 100_000_000.0) * 100.0;

            std::println!(
                " {:>2}   | {:>21} | {:>12.4}%",
                depth,
                cpu_spent,
                percentage
            );
            assert!(cpu_spent < 100_000_000);
        }
        std::println!("---------------------------------------------------------");
    }

    #[test]
    fn benchmark_batch_verification_scenarios() {
        let (env, _, updater, client) = setup_bench_env();
        let batch_sizes = [1, 3, 5];

        extern crate std;
        std::println!("\n=== BATCH TRANSACTION SCENARIOS ===");
        std::println!("---------------------------------------------------------");
        std::println!("Batch Size | CPU Instructions Used | Status Boundary");
        std::println!("---------------------------------------------------------");

        let mut sequential_epoch = 0u64;

        for &size in batch_sizes.iter() {
            env.cost_estimate().budget().reset_default();

            for i in 0..size {
                sequential_epoch += 1;
                let user = Address::generate(&env);

                let mut id_raw = [0u8; 14];
                id_raw[..10].copy_from_slice(b"VER-BATCH-");
                id_raw[10..14].copy_from_slice(&[48 + (size as u8), 48 + (i as u8), b'M', b'N']);
                let registry_id_str = core::str::from_utf8(&id_raw).unwrap();
                let registry_id = String::from_str(&env, registry_id_str);

                // Generate the precise contract structural layout leaf hash
                let leaf_hash =
                    MerkleBridge::compute_leaf_hash(&env, &registry_id, CreditStatus::Available);
                let sibling = generate_deterministic_sibling(&env, 99);

                let combined_root = contract_hash_pair(&env, &leaf_hash, &sibling);

                let mut proof_path = Vec::new(&env);
                proof_path.push_back(sibling);

                client.update_root(&updater, &sequential_epoch, &combined_root);
                finalize_root(&env, &client, &updater, sequential_epoch);
                client.mint_wrapped(&user, &registry_id, &proof_path, &0, &sequential_epoch);
            }

            let cumulative_cpu = env.cost_estimate().budget().cpu_instruction_cost();
            let safe_status = if cumulative_cpu < 100_000_000 {
                "PASSED"
            } else {
                "EXCEEDED BUDGET"
            };
            std::println!(
                "    {:>2}     | {:>21} | {}",
                size,
                cumulative_cpu,
                safe_status
            );
        }
        std::println!("---------------------------------------------------------");
    }

    #[test]
    fn benchmark_worst_case_historical_storage_access() {
        let (env, _, updater, client) = setup_bench_env();

        for epoch in 1..=50 {
            let mut bytes = [0u8; 32];
            bytes[0] = epoch as u8;
            let root = BytesN::from_array(&env, &bytes);
            client.update_root(&updater, &epoch, &root);
            finalize_root(&env, &client, &updater, epoch);
        }

        env.cost_estimate().budget().reset_default();
        let _old_root = client.get_root(&1);

        let cpu_spent = env.cost_estimate().budget().cpu_instruction_cost();
        extern crate std;
        std::println!("\n=== HISTORICAL STORAGE ACCESS LOOKUP ===");
        std::println!(
            "CPU Instructions for Historical Epoch Read: {}\n",
            cpu_spent
        );
    }
}
