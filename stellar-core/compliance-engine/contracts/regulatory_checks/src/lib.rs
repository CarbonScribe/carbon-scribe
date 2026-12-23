#![no_std]
use soroban_sdk::{contract, contractimpl, xdr::ToXdr, Address, Bytes, BytesN, Env, String, Vec};

mod errors;
mod events;
mod storage;

#[cfg(test)]
mod test;

pub use errors::ContractError;
pub use storage::{DataKey, JurisdictionRule, OperationType, PendingApproval, ValidationResult};

/// Default window, in seconds, during which a pending approval can be
/// approved and, once approved, remains valid (7 days). The admin can
/// override it with `set_approval_validity`.
pub const APPROVAL_VALIDITY_SECS: u64 = 7 * 24 * 60 * 60;

#[contract]
pub struct RegulatoryCheck;

#[contractimpl]
impl RegulatoryCheck {
    /// Returns true if the contract has been initialized.
    pub fn is_initialized(env: Env) -> bool {
        env.storage().instance().has(&DataKey::Admin)
    }

    /// One-time initialization of the contract.
    /// Sets admin, governance, carbon_asset_contract, and active rules storage.
    /// Returns ContractError::AlreadyInitialized if called more than once.
    pub fn initialize(
        env: Env,
        admin: Address,
        governance: Address,
        carbon_asset_contract: Address,
    ) -> Result<(), ContractError> {
        if Self::is_initialized(env.clone()) {
            events::emit_reinitialization_attempted_event(&env, admin);
            return Err(ContractError::AlreadyInitialized);
        }

        admin.require_auth();

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::Governance, &governance);
        env.storage()
            .instance()
            .set(&DataKey::CarbonAssetContract, &carbon_asset_contract);

        // Initialize empty active rules list
        let active_rules: Vec<String> = Vec::new(&env);
        env.storage()
            .instance()
            .set(&DataKey::ActiveRuleIds, &active_rules);

        events::emit_initialized_event(&env, admin, governance, carbon_asset_contract);

        Ok(())
    }

    // ========================================================================
    // Rule Management
    // ========================================================================

    /// Add a new jurisdiction rule
    /// Emits a RuleAdded event after the rule is stored successfully.
    pub fn add_rule(
        env: Env,
        caller: Address,
        mut rule: JurisdictionRule,
    ) -> Result<(), ContractError> {
        caller.require_auth();

        let governance: Address = env
            .storage()
            .instance()
            .get(&DataKey::Governance)
            .ok_or(ContractError::NotInitialized)?;

        if caller != governance {
            return Err(ContractError::NotAuthorized);
        }

        Self::validate_rule_schema(&env, &mut rule)?;
        let rule_key = DataKey::Rule(rule.rule_id.clone());

        // Check if rule_id already exists
        if env.storage().persistent().has(&rule_key) {
            return Err(ContractError::RuleAlreadyExists);
        }

        // Check for logical duplicate/conflict
        let active_rules: Vec<String> = env
            .storage()
            .instance()
            .get(&DataKey::ActiveRuleIds)
            .unwrap_or(Vec::new(&env));
        for rid in active_rules.iter() {
            let existing_key = DataKey::Rule(rid.clone());
            if let Some(existing_rule) = env
                .storage()
                .persistent()
                .get::<DataKey, JurisdictionRule>(&existing_key)
            {
                if Self::rules_conflict(&env, &rule, &existing_rule) {
                    soroban_sdk::log!(
                        &env,
                        "Rule conflict: attempted to add rule {:?} which conflicts with existing rule {:?}",
                        rule,
                        existing_rule
                    );
                    return Err(ContractError::RuleConflict);
                }
            }
        }

        // Version numbering is contract-controlled: a brand-new rule always
        // starts at version 1, regardless of whatever value the caller put
        // in `rule.version`.
        rule.version = 1;
        env.storage()
            .persistent()
            .set(&DataKey::RuleVersion(rule.rule_id.clone()), &1u32);

        // Store the rule
        env.storage().persistent().set(&rule_key, &rule);

        // Add to active rules list
        let mut active_rules: Vec<String> = env
            .storage()
            .instance()
            .get(&DataKey::ActiveRuleIds)
            .unwrap_or(Vec::new(&env));
        active_rules.push_back(rule.rule_id.clone());
        env.storage()
            .instance()
            .set(&DataKey::ActiveRuleIds, &active_rules);

        // Emit RuleAdded event after state changes
        events::emit_rule_added_event(
            &env,
            rule.rule_id.clone(),
            rule.source_jur.clone(),
            rule.dest_jur.clone(),
            rule.host_jur.clone(),
            rule.operation,
            rule.is_allowed,
            rule.required_authority,
            caller,
        );

        Ok(())
    }

    /// Returns true if two rules are logically equivalent or would cause enforcement ambiguity.
    fn rules_conflict(env: &Env, a: &JurisdictionRule, b: &JurisdictionRule) -> bool {
        Self::normalize_jurisdiction(env, &a.source_jur)
            == Self::normalize_jurisdiction(env, &b.source_jur)
            && Self::normalize_jurisdiction(env, &a.dest_jur)
                == Self::normalize_jurisdiction(env, &b.dest_jur)
            && Self::normalize_jurisdiction(env, &a.host_jur)
                == Self::normalize_jurisdiction(env, &b.host_jur)
            && a.operation == b.operation
            && a.is_allowed == b.is_allowed
            && a.required_authority == b.required_authority
    }

    /// Update an existing rule
    /// Emits a RuleUpdated event after the rule is updated.
    pub fn update_rule(
        env: Env,
        caller: Address,
        mut rule: JurisdictionRule,
    ) -> Result<(), ContractError> {
        caller.require_auth();

        let governance: Address = env
            .storage()
            .instance()
            .get(&DataKey::Governance)
            .ok_or(ContractError::NotInitialized)?;

        if caller != governance {
            return Err(ContractError::NotAuthorized);
        }

        Self::validate_rule_schema(&env, &mut rule)?;
        let rule_key = DataKey::Rule(rule.rule_id.clone());

        // Retrieve the old rule before updating
        let old_rule: JurisdictionRule = env
            .storage()
            .persistent()
            .get(&rule_key)
            .ok_or(ContractError::RuleNotFound)?;

        // Check for logical duplicate/conflict against other *active* rules
        // (excluding this rule's own current entry — updating a rule to its
        // own unchanged content, or to a new state that just happens to
        // resemble its own prior content, is not a conflict).
        let active_rules: Vec<String> = env
            .storage()
            .instance()
            .get(&DataKey::ActiveRuleIds)
            .unwrap_or(Vec::new(&env));
        for rid in active_rules.iter() {
            if rid == rule.rule_id {
                continue;
            }
            let existing_key = DataKey::Rule(rid.clone());
            if let Some(existing_rule) = env
                .storage()
                .persistent()
                .get::<DataKey, JurisdictionRule>(&existing_key)
            {
                if Self::rules_conflict(&env, &rule, &existing_rule) {
                    soroban_sdk::log!(
                        &env,
                        "Rule conflict: attempted to update rule {:?} into a state that conflicts with existing rule {:?}",
                        rule,
                        existing_rule
                    );
                    return Err(ContractError::RuleConflict);
                }
            }
        }

        // Compute hashes for change detection before overwriting
        let old_rule_hash = events::compute_rule_hash(&env, &old_rule);

        // Archive the pre-update content under its own version number
        // (#565) — the prior content is retained on-chain, not only its
        // hash in the emitted event, so it remains queryable via
        // get_rule_history/get_rule_at_version for audit/legal traceability.
        env.storage().persistent().set(
            &DataKey::RuleHistory(rule.rule_id.clone(), old_rule.version),
            &old_rule,
        );

        // Version numbering is contract-controlled: always the prior
        // version + 1, regardless of whatever value the caller put in
        // `rule.version`.
        let new_version = old_rule.version + 1;
        rule.version = new_version;
        env.storage()
            .persistent()
            .set(&DataKey::RuleVersion(rule.rule_id.clone()), &new_version);

        let new_rule_hash = events::compute_rule_hash(&env, &rule);

        // Store the updated rule
        env.storage().persistent().set(&rule_key, &rule);

        // Emit RuleUpdated event after state change
        events::emit_rule_updated_event(
            &env,
            rule.rule_id.clone(),
            old_rule_hash,
            new_rule_hash,
            caller,
        );

        Ok(())
    }

    /// Deactivate a rule
    /// Emits a RuleDeactivated event after the rule is removed.
    pub fn deactivate_rule(
        env: Env,
        caller: Address,
        rule_id: String,
    ) -> Result<(), ContractError> {
        caller.require_auth();

        let governance: Address = env
            .storage()
            .instance()
            .get(&DataKey::Governance)
            .ok_or(ContractError::NotInitialized)?;

        if caller != governance {
            return Err(ContractError::NotAuthorized);
        }

        let rule_key = DataKey::Rule(rule_id.clone());

        let current_rule: JurisdictionRule = env
            .storage()
            .persistent()
            .get(&rule_key)
            .ok_or(ContractError::RuleNotFound)?;

        // Archive the final content instead of erasing it (#565) — the rule
        // is no longer active/enforceable, but its content remains
        // queryable via get_rule_history/get_rule_at_version.
        // DataKey::RuleVersion(rule_id) is deliberately left in place (not
        // removed alongside rule_key) so that lookup keeps working after
        // deactivation.
        env.storage().persistent().set(
            &DataKey::RuleHistory(rule_id.clone(), current_rule.version),
            &current_rule,
        );

        // Remove the rule
        env.storage().persistent().remove(&rule_key);

        // Remove from active rules list
        let active_rules: Vec<String> = env
            .storage()
            .instance()
            .get(&DataKey::ActiveRuleIds)
            .unwrap_or(Vec::new(&env));

        let mut new_rules = Vec::new(&env);
        for rid in active_rules.iter() {
            if rid != rule_id {
                new_rules.push_back(rid);
            }
        }
        env.storage()
            .instance()
            .set(&DataKey::ActiveRuleIds, &new_rules);

        // Emit RuleDeactivated event after state changes
        events::emit_rule_deactivated_event(&env, rule_id, caller);

        Ok(())
    }

    // ========================================================================
    // Jurisdiction Management
    // ========================================================================

    /// Set or update the normalized jurisdiction for an address (admin-only).
    ///
    /// Reads the existing value first. If the normalized `jurisdiction` equals
    /// the stored value, skips both the persistent write and event emission
    /// (idempotent no-op, avoiding redundant rent/write cost and noise).
    /// Otherwise persists the new value and emits `("jur_set", account)` with
    /// `{ previous, new, caller, timestamp }` (#926).
    pub fn set_address_jurisdiction(
        env: Env,
        caller: Address,
        account: Address,
        jurisdiction: String,
    ) -> Result<(), ContractError> {
        Self::require_admin(&env, &caller)?;

        let jurisdiction = Self::normalize_jurisdiction(&env, &jurisdiction);
        let key = DataKey::AddressJurisdiction(account.clone());
        let previous: Option<String> = env.storage().persistent().get(&key);

        if previous.as_ref() == Some(&jurisdiction) {
            return Ok(());
        }

        env.storage().persistent().set(&key, &jurisdiction);
        events::emit_jurisdiction_set_event(&env, account, previous, jurisdiction, caller);

        Ok(())
    }

    /// Clear the jurisdiction assigned to an address (admin-only).
    ///
    /// Removes `DataKey::AddressJurisdiction(account)` and emits
    /// `("jur_clr", account)` with `{ previous, caller, timestamp }`.
    /// If the address has no jurisdiction stored, returns `Ok(())` without
    /// modifying storage or emitting an event (idempotent no-op, #926).
    pub fn clear_address_jurisdiction(
        env: Env,
        caller: Address,
        account: Address,
    ) -> Result<(), ContractError> {
        Self::require_admin(&env, &caller)?;

        let key = DataKey::AddressJurisdiction(account.clone());
        let Some(previous): Option<String> = env.storage().persistent().get(&key) else {
            return Ok(());
        };

        env.storage().persistent().remove(&key);
        events::emit_jurisdiction_cleared_event(&env, account, previous, caller);

        Ok(())
    }

    /// Get jurisdiction for an address
    pub fn get_address_jurisdiction(env: Env, account: Address) -> Option<String> {
        let key = DataKey::AddressJurisdiction(account);
        env.storage().persistent().get(&key)
    }

    fn require_admin(env: &Env, caller: &Address) -> Result<(), ContractError> {
        caller.require_auth();

        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(ContractError::NotInitialized)?;

        if *caller != admin {
            return Err(ContractError::NotAuthorized);
        }

        Ok(())
    }

    // ========================================================================
    // Compliance Validation
    // ========================================================================

    /// Primary validation function called by CarbonAsset contract
    pub fn validate_transaction(
        env: Env,
        source_address: Address,
        destination_address: Address,
        operation: OperationType,
        host_jurisdiction: String,
    ) -> ValidationResult {
        let source_jur = Self::get_address_jurisdiction(env.clone(), source_address.clone());

        let dest_jur = Self::get_address_jurisdiction(env.clone(), destination_address.clone());

        if source_jur.is_none() || dest_jur.is_none() {
            return ValidationResult {
                is_compliant: false,
                rule_id: None,
                requires_authorization: false,
                authority_address: None,
                error_message: Some(String::from_str(&env, "Jurisdiction not set for address")),
            };
        }

        let source_jur = Self::normalize_jurisdiction(&env, &source_jur.unwrap());
        let dest_jur = Self::normalize_jurisdiction(&env, &dest_jur.unwrap());
        let host_jurisdiction = Self::normalize_jurisdiction(&env, &host_jurisdiction);

        // Evaluate rules in explicit priority order rather than the order they
        // happened to be inserted into ActiveRuleIds, so the governing rule for
        // a transaction is a property of the rule set and not of its history.
        let ordered_rules = Self::rules_in_priority_order(&env);

        // Find matching rule
        for rule in ordered_rules.iter() {
            if Self::rule_matches(
                &env,
                &rule,
                &source_jur,
                &dest_jur,
                &host_jurisdiction,
                &operation,
            ) {
                // Rule matched
                if rule.is_allowed {
                    if let Some(authority) = rule.required_authority.clone() {
                        // Requires authorization
                        return ValidationResult {
                            is_compliant: true,
                            rule_id: Some(rule.rule_id.clone()),
                            requires_authorization: true,
                            authority_address: Some(authority),
                            error_message: None,
                        };
                    } else {
                        // Allowed without authorization
                        return ValidationResult {
                            is_compliant: true,
                            rule_id: Some(rule.rule_id.clone()),
                            requires_authorization: false,
                            authority_address: None,
                            error_message: None,
                        };
                    }
                } else {
                    // Explicitly prohibited
                    return ValidationResult {
                        is_compliant: false,
                        rule_id: Some(rule.rule_id.clone()),
                        requires_authorization: false,
                        authority_address: None,
                        error_message: Some(String::from_str(
                            &env,
                            "Transaction prohibited by rule",
                        )),
                    };
                }
            }
        }

        // No matching rule found - default to non-compliant
        ValidationResult {
            is_compliant: false,
            rule_id: None,
            requires_authorization: false,
            authority_address: None,
            error_message: Some(String::from_str(&env, "No matching rule found")),
        }
    }

    // ========================================================================
    // Authority Approval
    // ========================================================================

    /// Record authorization from required authority
    pub fn record_authorization(
        env: Env,
        authority: Address,
        approval_key: BytesN<32>,
    ) -> Result<(), ContractError> {
        authority.require_auth();

        let key = DataKey::PendingApproval(approval_key.clone());

        let mut pending: PendingApproval = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(ContractError::InvalidApprovalKey)?;

        if Self::is_expired(&env, &pending) {
            return Err(ContractError::ApprovalExpired);
        }

        // Mark as approved
        pending.approved = true;
        env.storage().persistent().set(&key, &pending);

        Ok(())
    }

    /// Create a pending approval request and return its on-chain derived key.
    ///
    /// Security model (#819):
    /// * `requester` must authorize the call and must be either the `source`
    ///   of the operation or the configured carbon asset contract (when the
    ///   approval is opened cross-contract during a transfer/retirement).
    /// * The key is never supplied by the caller. It is derived as
    ///   `sha256(token_id || source || destination || operation || nonce)`,
    ///   where `nonce` is a per-source counter incremented on every call, so
    ///   keys are unique over time and cannot be squatted in advance.
    /// * An existing approval is never overwritten; a collision returns
    ///   `ContractError::ApprovalAlreadyExists`, so an approved transfer can
    ///   never be reset to unapproved.
    /// * An `appr_new` event is published with the key and all of its inputs.
    pub fn create_pending_approval(
        env: Env,
        requester: Address,
        token_id: u32,
        source: Address,
        destination: Address,
        operation: OperationType,
    ) -> Result<BytesN<32>, ContractError> {
        let carbon_asset_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::CarbonAssetContract)
            .ok_or(ContractError::NotInitialized)?;

        requester.require_auth();

        if requester != source && requester != carbon_asset_contract {
            return Err(ContractError::NotAuthorized);
        }

        let nonce_key = DataKey::ApprovalNonce(source.clone());
        let nonce: u64 = env.storage().persistent().get(&nonce_key).unwrap_or(0);

        let approval_key =
            Self::derive_approval_key(&env, token_id, &source, &destination, &operation, nonce);
        let key = DataKey::PendingApproval(approval_key.clone());

        if env.storage().persistent().has(&key) {
            return Err(ContractError::ApprovalAlreadyExists);
        }

        let pending = PendingApproval {
            token_id,
            source: source.clone(),
            destination: destination.clone(),
            operation: operation.clone(),
            timestamp: env.ledger().timestamp(),
            approved: false,
        };
        env.storage().persistent().set(&key, &pending);
        env.storage().persistent().set(&nonce_key, &(nonce + 1));

        events::emit_approval_created_event(
            &env,
            approval_key.clone(),
            requester,
            token_id,
            source,
            destination,
            operation,
            nonce,
        );

        Ok(approval_key)
    }

    /// Check if approval exists and is valid
    pub fn check_approval(env: Env, approval_key: BytesN<32>) -> bool {
        let key = DataKey::PendingApproval(approval_key);

        if let Some(pending) = env
            .storage()
            .persistent()
            .get::<DataKey, PendingApproval>(&key)
        {
            pending.approved && !Self::is_expired(&env, &pending)
        } else {
            false
        }
    }

    /// Returns the stored pending approval for `approval_key`, if any.
    pub fn get_pending_approval(env: Env, approval_key: BytesN<32>) -> Option<PendingApproval> {
        env.storage()
            .persistent()
            .get(&DataKey::PendingApproval(approval_key))
    }

    /// Returns the nonce that the next approval created for `source` will use.
    pub fn get_approval_nonce(env: Env, source: Address) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::ApprovalNonce(source))
            .unwrap_or(0)
    }

    /// Returns the approval validity window in seconds.
    pub fn get_approval_validity(env: Env) -> u64 {
        Self::approval_validity(&env)
    }

    /// Admin-only: set the approval validity window in seconds (must be > 0).
    pub fn set_approval_validity(
        env: Env,
        caller: Address,
        validity_secs: u64,
    ) -> Result<(), ContractError> {
        caller.require_auth();

        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(ContractError::NotInitialized)?;

        if caller != admin {
            return Err(ContractError::NotAuthorized);
        }
        if validity_secs == 0 {
            return Err(ContractError::InvalidApprovalValidity);
        }

        env.storage()
            .instance()
            .set(&DataKey::ApprovalValidity, &validity_secs);
        Ok(())
    }

    fn approval_validity(env: &Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::ApprovalValidity)
            .unwrap_or(APPROVAL_VALIDITY_SECS)
    }

    fn is_expired(env: &Env, pending: &PendingApproval) -> bool {
        let expires_at = pending
            .timestamp
            .saturating_add(Self::approval_validity(env));
        env.ledger().timestamp() > expires_at
    }

    /// `sha256(token_id || source || destination || operation || nonce)`.
    /// Addresses are XDR-encoded (self-delimiting), integers are big-endian.
    fn derive_approval_key(
        env: &Env,
        token_id: u32,
        source: &Address,
        destination: &Address,
        operation: &OperationType,
        nonce: u64,
    ) -> BytesN<32> {
        let mut payload = Bytes::new(env);
        payload.append(&Bytes::from_array(env, &token_id.to_be_bytes()));
        payload.append(&source.clone().to_xdr(env));
        payload.append(&destination.clone().to_xdr(env));
        let op: u32 = match operation {
            OperationType::TRANSFER => 0,
            OperationType::RETIREMENT => 1,
        };
        payload.append(&Bytes::from_array(env, &op.to_be_bytes()));
        payload.append(&Bytes::from_array(env, &nonce.to_be_bytes()));
        env.crypto().sha256(&payload).into()
    }

    // ========================================================================
    // Helper Functions
    // ========================================================================

    fn validate_rule_schema(
        env: &Env,
        rule: &mut JurisdictionRule,
    ) -> Result<(), ContractError> {
        if rule.rule_id.len() == 0
            || rule.rule_id.len() > 100
            || rule.description.len() > 100
            || rule.source_jur.len() > 10
            || rule.dest_jur.len() > 10
            || rule.host_jur.len() > 10
        {
            return Err(ContractError::InvalidRuleSchema);
        }

        rule.source_jur = Self::normalize_jurisdiction(env, &rule.source_jur);
        rule.dest_jur = Self::normalize_jurisdiction(env, &rule.dest_jur);
        rule.host_jur = Self::normalize_jurisdiction(env, &rule.host_jur);

        if rule.source_jur.len() == 0 || rule.dest_jur.len() == 0 || rule.host_jur.len() == 0 {
            return Err(ContractError::InvalidRuleSchema);
        }

        Ok(())
    }

    fn normalize_jurisdiction(env: &Env, jurisdiction: &String) -> String {
        if jurisdiction.len() > 10 {
            return jurisdiction.clone();
        }

        let bytes = jurisdiction.to_bytes();
        let mut start = 0;
        let mut end = jurisdiction.len();

        while start < end && bytes.get(start).unwrap_or(0).is_ascii_whitespace() {
            start += 1;
        }
        while end > start && bytes.get(end - 1).unwrap_or(0).is_ascii_whitespace() {
            end -= 1;
        }

        let mut normalized = [0u8; 10];
        let mut normalized_len = 0;
        for index in start..end {
            let byte = bytes.get(index).unwrap_or(0);
            normalized[normalized_len] = match byte {
                b'a'..=b'z' => byte - 32,
                _ => byte,
            };
            normalized_len += 1;
        }
        String::from_bytes(env, &normalized[..normalized_len])
    }

    fn rule_matches(
        env: &Env,
        rule: &JurisdictionRule,
        source_jur: &String,
        dest_jur: &String,
        host_jur: &String,
        operation: &OperationType,
    ) -> bool {
        let any = String::from_str(env, "ANY");

        if rule.operation != *operation {
            return false;
        }

        let rule_source = Self::normalize_jurisdiction(env, &rule.source_jur);
        let rule_dest = Self::normalize_jurisdiction(env, &rule.dest_jur);
        let rule_host = Self::normalize_jurisdiction(env, &rule.host_jur);

        if rule_source != any && rule_source != *source_jur {
            return false;
        }

        if rule_dest != any && rule_dest != *dest_jur {
            return false;
        }

        if rule_host != any && rule_host != *host_jur {
            return false;
        }

        true
    }

    // ========================================================================
    // Admin Functions
    // ========================================================================

    /// Update admin address
    pub fn update_admin(
        env: Env,
        caller: Address,
        new_admin: Address,
    ) -> Result<(), ContractError> {
        caller.require_auth();

        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(ContractError::NotInitialized)?;

        if caller != admin {
            return Err(ContractError::NotAuthorized);
        }

        env.storage().instance().set(&DataKey::Admin, &new_admin);
        Ok(())
    }

    /// Update governance address
    pub fn update_governance(
        env: Env,
        caller: Address,
        new_governance: Address,
    ) -> Result<(), ContractError> {
        caller.require_auth();

        let governance: Address = env
            .storage()
            .instance()
            .get(&DataKey::Governance)
            .ok_or(ContractError::NotInitialized)?;

        if caller != governance {
            return Err(ContractError::NotAuthorized);
        }

        env.storage()
            .instance()
            .set(&DataKey::Governance, &new_governance);
        Ok(())
    }

    /// Get rule by ID. Returns the current, live rule — `None` once the
    /// rule has been deactivated, even though its content is still
    /// retrievable via `get_rule_history`/`get_rule_at_version` (#565).
    pub fn get_rule(env: Env, rule_id: String) -> Option<JurisdictionRule> {
        let key = DataKey::Rule(rule_id);
        env.storage().persistent().get(&key)
    }

    /// Returns every version of a rule ever seen, oldest first: each
    /// superseded version archived by `update_rule`/`deactivate_rule`,
    /// followed by the current live version if the rule is still active
    /// (#565). Returns an empty vector if `rule_id` has never existed.
    pub fn get_rule_history(env: Env, rule_id: String) -> Vec<JurisdictionRule> {
        let mut history = Vec::new(&env);

        let latest_version: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::RuleVersion(rule_id.clone()))
            .unwrap_or(0);

        for version in 1..=latest_version {
            if let Some(archived) = env
                .storage()
                .persistent()
                .get::<DataKey, JurisdictionRule>(&DataKey::RuleHistory(rule_id.clone(), version))
            {
                history.push_back(archived);
            }
        }

        // The current live version (if the rule is still active) hasn't
        // been archived yet — it only gets archived on the *next*
        // update_rule/deactivate_rule call — so append it explicitly.
        if let Some(current) = env
            .storage()
            .persistent()
            .get::<DataKey, JurisdictionRule>(&DataKey::Rule(rule_id))
        {
            history.push_back(current);
        }

        history
    }

    /// Resolves a rule's content as of a specific version number, whether
    /// that version is the current live one or an archived, superseded one
    /// (#565). Returns `None` if `rule_id` never had that version.
    pub fn get_rule_at_version(
        env: Env,
        rule_id: String,
        version: u32,
    ) -> Option<JurisdictionRule> {
        if let Some(current) = env
            .storage()
            .persistent()
            .get::<DataKey, JurisdictionRule>(&DataKey::Rule(rule_id.clone()))
        {
            if current.version == version {
                return Some(current);
            }
        }

        env.storage()
            .persistent()
            .get(&DataKey::RuleHistory(rule_id, version))
    }

    /// Get all active rule IDs, in raw storage-insertion order.
    ///
    /// This is *not* the order rules are evaluated in — see
    /// `get_rules_by_priority` for that.
    pub fn get_active_rules(env: Env) -> Vec<String> {
        env.storage()
            .instance()
            .get(&DataKey::ActiveRuleIds)
            .unwrap_or(Vec::new(&env))
    }

    /// Get the active rules in exactly the order `validate_transaction`
    /// evaluates them: ascending `priority` (lower wins), ties broken by
    /// ascending `rule_id`.
    ///
    /// Operators can call this to audit precedence directly instead of
    /// re-deriving it from insertion order.
    pub fn get_rules_by_priority(env: Env) -> Vec<JurisdictionRule> {
        Self::rules_in_priority_order(&env)
    }

    /// Loads every active rule and returns them in evaluation order.
    ///
    /// Rule IDs with no stored rule are skipped rather than trapping, matching
    /// the tolerance the previous inline loop had for a dangling ID.
    fn rules_in_priority_order(env: &Env) -> Vec<JurisdictionRule> {
        let active_rule_ids: Vec<String> = env
            .storage()
            .instance()
            .get(&DataKey::ActiveRuleIds)
            .unwrap_or(Vec::new(env));

        // Insertion sort: the active rule set is small and bounded by
        // governance, and this avoids allocating a scratch buffer in a
        // no_std contract.
        let mut ordered: Vec<JurisdictionRule> = Vec::new(env);
        for rule_id in active_rule_ids.iter() {
            let rule_key = DataKey::Rule(rule_id.clone());
            let rule: JurisdictionRule = match env
                .storage()
                .persistent()
                .get::<DataKey, JurisdictionRule>(&rule_key)
            {
                Some(r) => r,
                None => continue,
            };

            let mut position = ordered.len();
            for index in 0..ordered.len() {
                let existing = match ordered.get(index) {
                    Some(e) => e,
                    None => continue,
                };
                if Self::rule_precedes(&rule, &existing) {
                    position = index;
                    break;
                }
            }
            ordered.insert(position, rule);
        }

        ordered
    }

    /// Returns true when rule `a` must be evaluated before rule `b`.
    ///
    /// Precedence is lower `priority` first; equal priorities are ordered by
    /// ascending `rule_id`. Because `rule_id` is unique across active rules,
    /// this is a total order — two distinct rules can never tie, so the
    /// evaluated sequence is fully deterministic.
    fn rule_precedes(a: &JurisdictionRule, b: &JurisdictionRule) -> bool {
        if a.priority != b.priority {
            return a.priority < b.priority;
        }
        a.rule_id < b.rule_id
    }
}
