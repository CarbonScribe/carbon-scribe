#![cfg(test)]

use super::*;
use soroban_sdk::testutils::Ledger;
use soroban_sdk::{testutils::Address as _, Address, BytesN, Env, String};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Set up a contract, initialise it, and authorize `emitter`.
/// Returns `(env, client, admin, emitter)`.
fn setup() -> (Env, AuditTrailContractClient<'static>, Address, Address) {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let emitter = Address::generate(&env);

    client.initialize(&admin);
    env.mock_all_auths();
    client.authorize_emitter(&emitter);

    (env, client, admin, emitter)
}

// ---------------------------------------------------------------------------
// Existing tests (updated for new record_event signature)
// ---------------------------------------------------------------------------

#[test]
fn test_initialize_and_auth() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    let emitter = Address::generate(&env);

    client.initialize(&admin);
    env.mock_all_auths();

    client.authorize_emitter(&emitter);
    assert!(client.is_authorized(&emitter));

    client.revoke_emitter(&emitter);
    assert!(!client.is_authorized(&emitter));
}

#[test]
fn test_record_and_query_event() {
    let (env, client, _admin, emitter) = setup();

    let event_type = String::from_str(&env, "TOKEN_MINTED");
    let primary_id = String::from_str(&env, "project-123");
    let event_data = String::from_str(&env, "{\"amount\": 100}");
    let tx_hash = BytesN::from_array(&env, &[0; 32]);

    let event_id = client.record_event(
        &emitter,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );

    // The stored event must carry the caller's address in emitting_contract.
    let stored_event = client.get_event(&event_id).unwrap();
    assert_eq!(stored_event.event_type, event_type);
    assert_eq!(stored_event.primary_entity_id, primary_id);
    assert_eq!(
        stored_event.emitting_contract, emitter,
        "emitting_contract must equal the authenticated caller"
    );

    let entity_events = client.get_events_by_entity(&primary_id);
    assert_eq!(entity_events.len(), 1);
    assert_eq!(entity_events.get(0).unwrap().event_id, event_id);

    let contract_events = client.get_events_by_contract(&emitter);
    assert_eq!(contract_events.len(), 1);

    let timestamp = env.ledger().timestamp();
    let time_events = client.get_events_by_type_and_time(&event_type, &timestamp);
    assert_eq!(time_events.len(), 1);
}

#[test]
fn test_unknown_event_type_is_rejected_without_recording() {
    let (env, client, _admin, emitter) = setup();
    let event_type = String::from_str(&env, "TOKEN_MINTED ");
    let result = client.try_record_event(
        &emitter,
        &event_type,
        &String::from_str(&env, "project-123"),
        &None,
        &String::from_str(&env, "{}"),
        &BytesN::from_array(&env, &[9; 32]),
    );

    assert_eq!(result, Err(Ok(AuditTrailError::UnknownEventType)));
    assert_eq!(client.get_event_count(), 0);
}

#[test]
fn test_legacy_stored_event_remains_readable() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    client.initialize(&admin);

    let tx_hash = BytesN::from_array(&env, &[42; 32]);
    let timestamp = env.ledger().timestamp();
    let event_id = AuditTrailContract::derive_legacy_event_id(&env, &tx_hash, timestamp, None);
    let legacy_event = LegacyAuditEvent {
        event_id: event_id.clone(),
        timestamp,
        event_type: String::from_str(&env, "LEGACY_EVENT"),
        emitting_contract: Address::generate(&env),
        primary_entity_id: String::from_str(&env, "legacy-entity"),
        secondary_entity_id: None,
        event_data: String::from_str(&env, "{}"),
        tx_hash,
    };

    // Simulate a value written before AuditEvent gained prev_event_hash.
    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .set(&DataKey::Events(event_id.clone()), &legacy_event);
    });

    let stored = client.get_event(&event_id).unwrap();
    assert_eq!(stored.event_type, String::from_str(&env, "LEGACY_EVENT"));
    assert_eq!(stored.prev_event_hash, None);

    let mut legacy_segment = Vec::new(&env);
    legacy_segment.push_back(event_id);
    assert!(client.verify_chain_segment(&legacy_segment));
}

#[test]
fn test_oversized_event_payload() {
    let (env, client, _admin, emitter) = setup();

    let event_type = String::from_str(&env, "COMPLIANCE_REPORT");
    let primary_id = String::from_str(&env, "big-entity");
    let oversized = "A".repeat(crate::MAX_EVENT_PAYLOAD_SIZE as usize + 1);
    let event_data = String::from_str(&env, &oversized);
    let tx_hash = BytesN::from_array(&env, &[1; 32]);

    let result = client.try_record_event(
        &emitter,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );
    assert_eq!(result, Err(Ok(AuditTrailError::PayloadTooLarge)));
}

#[test]
fn test_event_id_collision_returns_typed_error_without_overwriting() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let emitter = Address::generate(&env);
    client.initialize(&admin);
    env.mock_all_auths();
    client.authorize_emitter(&emitter);

    let timestamp = env.ledger().timestamp();
    let tx_hash = BytesN::from_array(&env, &[55; 32]);
    let event_id = AuditTrailContract::derive_event_id(&env, &tx_hash, timestamp, 0, None);
    let existing_type = String::from_str(&env, "EXISTING_EVENT");
    let existing_event = AuditEvent {
        event_id: event_id.clone(),
        timestamp,
        event_type: existing_type.clone(),
        emitting_contract: emitter.clone(),
        primary_entity_id: String::from_str(&env, "existing-entity"),
        secondary_entity_id: None,
        event_data: String::from_str(&env, "existing"),
        tx_hash: tx_hash.clone(),
        event_nonce: Some(0),
        prev_event_hash: None,
    };
    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .set(&DataKey::Events(event_id.clone()), &existing_event);
    });

    let result = client.try_record_event(
        &emitter,
        &String::from_str(&env, "TARGET_UPDATE"),
        &String::from_str(&env, "new-entity"),
        &None,
        &String::from_str(&env, "new"),
        &tx_hash,
    );

    assert_eq!(result, Err(Ok(AuditTrailError::EventIdCollision)));
    assert_eq!(client.get_event(&event_id).unwrap().event_type, existing_type);
    assert_eq!(client.get_event_count(), 0);
}

#[test]
fn test_unauthorized_emitter() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    client.initialize(&admin);
    env.mock_all_auths();

    // This address was never added to the authorized-emitters list.
    let unauthorized = Address::generate(&env);

    let event_type = String::from_str(&env, "TOKEN_MINTED");
    let primary_id = String::from_str(&env, "project-123");
    let event_data = String::from_str(&env, "{}");
    let tx_hash = BytesN::from_array(&env, &[0; 32]);

    let result = client.try_record_event(
        &unauthorized,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );
    assert_eq!(result, Err(Ok(AuditTrailError::EmitterNotAuthorized)));
}

#[test]
fn test_retention_period_configuration() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    client.initialize(&admin);
    env.mock_all_auths();

    assert_eq!(client.get_retention_period(), 90 * 86400);

    client.set_retention_period(&(30 * 86400));
    assert_eq!(client.get_retention_period(), 30 * 86400);
}

#[test]
#[should_panic]
fn test_unauthorized_set_retention_period() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);

    let admin = Address::generate(&env);
    client.initialize(&admin);

    client.set_retention_period(&(30 * 86400));
}

#[test]
fn test_pruning_and_compaction() {
    let (env, client, _admin, emitter) = setup();

    client.set_retention_period(&86400);

    let event_type = String::from_str(&env, "USER_ACTION");
    let primary_id = String::from_str(&env, "entity-1");
    let event_data = String::from_str(&env, "data");
    let tx_hash = BytesN::from_array(&env, &[0; 32]);

    env.ledger().set_timestamp(0);
    let event_id_1 = client.record_event(
        &emitter,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );

    // A distinct tx_hash: an identical payload would be deduplicated (#821).
    env.ledger().set_timestamp(172800);
    let event_id_2 = client.record_event(
        &emitter,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &BytesN::from_array(&env, &[1; 32]),
    );

    assert_eq!(client.get_event_count(), 2);
    let bytes_before = client.get_total_storage_bytes();
    assert!(bytes_before > 0);

    env.ledger().set_timestamp(172801);

    let pruned = client.prune_old_events();
    assert_eq!(pruned, 1);

    assert_eq!(client.get_event_count(), 1);
    let bytes_after = client.get_total_storage_bytes();
    assert!(bytes_after < bytes_before);

    assert!(client.get_event(&event_id_1).is_none());
    assert!(client.get_event(&event_id_2).is_some());

    let entity_events = client.get_events_by_entity(&primary_id);
    assert_eq!(entity_events.len(), 1);
    assert_eq!(entity_events.get(0).unwrap().event_id, event_id_2);

    // Pruning leaves the chain tip untouched. A verification request spanning
    // the deleted event now fails rather than silently repairing the chain.
    assert_eq!(client.get_chain_tip(), Some(event_id_2.clone()));
    let mut pruned_chain = Vec::new(&env);
    pruned_chain.push_back(event_id_1);
    pruned_chain.push_back(event_id_2);
    assert!(!client.verify_chain_segment(&pruned_chain));
}

// ---------------------------------------------------------------------------
// NEW: Caller provenance / spoofing-prevention tests
// ---------------------------------------------------------------------------

/// Verify that `emitting_contract` stored in the event matches the address
/// used in the call.  Because `caller.require_auth()` is enforced, a contract
/// cannot pass a foreign address — the host would revert.  Under `mock_all_auths`
/// we confirm the happy path: authorized caller records under its own address.
#[test]
fn test_emitting_contract_reflects_actual_caller() {
    let (env, client, _admin, authorized_a) = setup();

    // Authorize a second contract.
    let authorized_b = Address::generate(&env);
    client.authorize_emitter(&authorized_b);

    let event_type = String::from_str(&env, "TOKEN_MINTED");
    let primary_id = String::from_str(&env, "entity-a");
    let event_data = String::from_str(&env, "{}");
    let tx_hash = BytesN::from_array(&env, &[2; 32]);

    // authorized_a records an event under its own address.
    let event_id = client.record_event(
        &authorized_a,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );

    let stored = client.get_event(&event_id).unwrap();
    assert_eq!(
        stored.emitting_contract, authorized_a,
        "emitting_contract must match the authorized caller passed in"
    );
    assert_ne!(
        stored.emitting_contract, authorized_b,
        "emitting_contract must NOT be a different authorized contract"
    );
}

/// Passing an unauthorized address (never added to the allowlist) must be
/// rejected with "Caller not authorized", regardless of what address is passed.
///
/// This verifies that the allowlist check prevents a non-member from recording
/// events even when they control the key for the address they provide.
#[test]
fn test_spoofing_unauthorized_address_is_rejected() {
    let (env, client, _admin, _authorized) = setup();

    // `attacker` was never authorized — call must fail immediately.
    let attacker = Address::generate(&env);

    let event_type = String::from_str(&env, "TOKEN_MINTED");
    let primary_id = String::from_str(&env, "victim-contract");
    let event_data = String::from_str(&env, "{\"spoofed\": true}");
    let tx_hash = BytesN::from_array(&env, &[3; 32]);

    let result = client.try_record_event(
        &attacker,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );
    assert_eq!(result, Err(Ok(AuditTrailError::EmitterNotAuthorized)));
}

/// A revoked emitter must not be able to record events after revocation.
#[test]
fn test_revoked_emitter_cannot_record_events() {
    let (env, client, _admin, emitter) = setup();

    // Revoke the previously-authorized emitter.
    client.revoke_emitter(&emitter);

    let event_type = String::from_str(&env, "TOKEN_MINTED");
    let primary_id = String::from_str(&env, "entity-x");
    let event_data = String::from_str(&env, "{}");
    let tx_hash = BytesN::from_array(&env, &[4; 32]);

    let result = client.try_record_event(
        &emitter,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );
    assert_eq!(result, Err(Ok(AuditTrailError::EmitterNotAuthorized)));
}

/// Two independently authorized contracts can each record events, and each
/// event's `emitting_contract` correctly identifies the respective caller.
#[test]
fn test_two_authorized_callers_produce_independent_records() {
    let (env, client, _admin, emitter_a) = setup();

    let emitter_b = Address::generate(&env);
    client.authorize_emitter(&emitter_b);

    let event_type = String::from_str(&env, "TOKEN_MINTED");
    let primary_id = String::from_str(&env, "shared-entity");
    let event_data = String::from_str(&env, "{}");

    // emitter_a records an event.
    let tx_hash_a = BytesN::from_array(&env, &[5; 32]);
    let event_id_a = client.record_event(
        &emitter_a,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash_a,
    );

    // emitter_b records an event at a slightly later timestamp.
    env.ledger().set_timestamp(env.ledger().timestamp() + 1);
    let tx_hash_b = BytesN::from_array(&env, &[6; 32]);
    let event_id_b = client.record_event(
        &emitter_b,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash_b,
    );

    let stored_a = client.get_event(&event_id_a).unwrap();
    let stored_b = client.get_event(&event_id_b).unwrap();

    assert_eq!(stored_a.emitting_contract, emitter_a);
    assert_eq!(stored_b.emitting_contract, emitter_b);

    // Both events appear in the shared entity index.
    let entity_events = client.get_events_by_entity(&primary_id);
    assert_eq!(entity_events.len(), 2);

    // Each contract index contains only its own events.
    assert_eq!(client.get_events_by_contract(&emitter_a).len(), 1);
    assert_eq!(client.get_events_by_contract(&emitter_b).len(), 1);
}

#[test]
fn test_hash_chain_links_events_and_detects_skips() {
    let (env, client, _admin, emitter) = setup();
    let event_type = String::from_str(&env, "USER_ACTION");
    let primary_id = String::from_str(&env, "chain-entity");
    // Reuse the same transaction hash and explicitly hold the ledger timestamp
    // constant to prove that each call still gets an independent event ID.
    // The payloads differ so the calls are not replays of one another (#821).
    let tx_hash = BytesN::from_array(&env, &[10; 32]);
    let timestamp = env.ledger().timestamp();
    env.ledger().set_timestamp(timestamp);

    let first_id = client.record_event(
        &emitter,
        &event_type,
        &primary_id,
        &None,
        &String::from_str(&env, "{\"step\":1}"),
        &tx_hash,
    );
    let first = client.get_event(&first_id).unwrap();
    assert_eq!(first.prev_event_hash, None);
    assert_eq!(client.get_chain_tip(), Some(first_id.clone()));

    let second_id = client.record_event(
        &emitter,
        &event_type,
        &primary_id,
        &None,
        &String::from_str(&env, "{\"step\":2}"),
        &tx_hash,
    );
    assert_ne!(second_id, first_id);
    let second = client.get_event(&second_id).unwrap();
    assert_eq!(second.prev_event_hash, Some(first_id.clone()));
    assert_eq!(first.tx_hash, tx_hash);
    assert_eq!(second.tx_hash, tx_hash);
    assert_eq!(first.timestamp, timestamp);
    assert_eq!(second.timestamp, timestamp);
    assert_eq!(first.event_nonce, Some(0));
    assert_eq!(second.event_nonce, Some(1));
    assert!(client.get_event(&first_id).is_some());
    assert!(client.get_event(&second_id).is_some());

    let third_id = client.record_event(
        &emitter,
        &event_type,
        &primary_id,
        &None,
        &String::from_str(&env, "{\"step\":3}"),
        &tx_hash,
    );
    assert_ne!(third_id, second_id);
    assert_eq!(client.get_event(&third_id).unwrap().event_nonce, Some(2));
    assert_eq!(client.get_chain_tip(), Some(third_id.clone()));

    let mut complete_chain = Vec::new(&env);
    complete_chain.push_back(first_id.clone());
    complete_chain.push_back(second_id.clone());
    complete_chain.push_back(third_id.clone());
    assert!(client.verify_chain_segment(&complete_chain));

    // Any contiguous sub-segment is also verifiable from its first event as
    // the anchor.
    let mut contiguous_segment = Vec::new(&env);
    contiguous_segment.push_back(second_id.clone());
    contiguous_segment.push_back(third_id.clone());
    assert!(client.verify_chain_segment(&contiguous_segment));

    // Omitting the middle event leaves a broken link, even though both
    // remaining events exist.
    let mut skipped_chain = Vec::new(&env);
    skipped_chain.push_back(first_id.clone());
    skipped_chain.push_back(third_id.clone());
    assert!(!client.verify_chain_segment(&skipped_chain));

    // A substituted/missing ID is rejected as a gap in the supplied segment.
    let mut substituted_chain = Vec::new(&env);
    substituted_chain.push_back(first_id);
    substituted_chain.push_back(BytesN::from_array(&env, &[99; 32]));
    substituted_chain.push_back(third_id);
    assert!(!client.verify_chain_segment(&substituted_chain));
}

#[test]
fn test_chain_tip_advances_across_authorized_emitters() {
    let (env, client, _admin, emitter_a) = setup();
    let emitter_b = Address::generate(&env);
    client.authorize_emitter(&emitter_b);

    assert_eq!(client.get_chain_tip(), None);

    let event_type = String::from_str(&env, "USER_ACTION");
    let primary_id = String::from_str(&env, "shared-chain-entity");
    let event_data = String::from_str(&env, "{}");
    let first_id = client.record_event(
        &emitter_a,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &BytesN::from_array(&env, &[20; 32]),
    );
    assert_eq!(client.get_chain_tip(), Some(first_id.clone()));

    env.ledger().set_timestamp(env.ledger().timestamp() + 1);
    let second_id = client.record_event(
        &emitter_b,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &BytesN::from_array(&env, &[21; 32]),
    );

    let second = client.get_event(&second_id).unwrap();
    assert_eq!(second.emitting_contract, emitter_b);
    assert_eq!(second.prev_event_hash, Some(first_id));
    assert_eq!(client.get_chain_tip(), Some(second_id));
}

/// An authorized contract cannot record an event attributed to a *different*
/// authorized contract.  Passing contract B's address when contract A should
/// be the caller violates the require_auth check.
///
/// Note: under `mock_all_auths` this test uses a separate auth scope to verify
/// that the allowlist check runs before auth, and that passing any address that
/// is NOT in the allowlist is rejected.  The case where an *authorized* address
/// tries to use another *authorized* address would be caught by require_auth on
/// the host.  We test the un-authorized variant here to verify the allowlist
/// itself prevents cross-identity writes.
#[test]
fn test_cannot_record_events_using_another_contracts_identity() {
    let (env, client, _admin, _emitter_a) = setup();

    // emitter_b is also authorized.
    let emitter_b = Address::generate(&env);
    client.authorize_emitter(&emitter_b);

    // A completely unauthorized address tries to record an event claiming to
    // be emitter_b.  The allowlist check sees the unauthorized address, emits
    // a provenance failure event, and returns EmitterNotAuthorized.
    let unauthorized = Address::generate(&env);

    let event_type = String::from_str(&env, "USER_ACTION");
    let primary_id = String::from_str(&env, "target");
    let event_data = String::from_str(&env, "{}");
    let tx_hash = BytesN::from_array(&env, &[7; 32]);

    let result = client.try_record_event(
        &unauthorized,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );
    assert_eq!(result, Err(Ok(AuditTrailError::EmitterNotAuthorized)));
}

/// Verify that `get_events_by_entity_paged` returns correct pages.
#[test]
fn test_paged_query() {
    let (env, client, _admin, emitter) = setup();

    let event_type = String::from_str(&env, "USER_ACTION");
    let primary_id = String::from_str(&env, "paged-entity");
    let event_data = String::from_str(&env, "{}");

    for i in 0u8..5 {
        let tx_hash = BytesN::from_array(&env, &[i; 32]);
        env.ledger().set_timestamp(env.ledger().timestamp() + 1);
        client.record_event(
            &emitter,
            &event_type,
            &primary_id,
            &None,
            &event_data,
            &tx_hash,
        );
    }

    // Page 0: first 3 events.
    let page0 = client.get_events_by_entity_paged(&primary_id, &0, &3);
    assert_eq!(page0.len(), 3);

    // Page 1: next 2 events.
    let page1 = client.get_events_by_entity_paged(&primary_id, &3, &3);
    assert_eq!(page1.len(), 2);

    // Beyond the end returns empty.
    let page2 = client.get_events_by_entity_paged(&primary_id, &10, &3);
    assert_eq!(page2.len(), 0);
}

// ---------------------------------------------------------------------------
// Typed initialization errors (issue #520)
// ---------------------------------------------------------------------------

#[test]
fn test_double_initialize_returns_already_initialized() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);

    client.initialize(&admin);

    let result = client.try_initialize(&admin);
    assert_eq!(result, Err(Ok(AuditTrailError::AlreadyInitialized)));
}

#[test]
fn test_authorize_emitter_before_init_returns_not_initialized() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);
    let emitter = Address::generate(&env);

    let result = client.try_authorize_emitter(&emitter);
    assert_eq!(result, Err(Ok(AuditTrailError::NotInitialized)));
}

#[test]
fn test_revoke_emitter_before_init_returns_not_initialized() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);
    let emitter = Address::generate(&env);

    let result = client.try_revoke_emitter(&emitter);
    assert_eq!(result, Err(Ok(AuditTrailError::NotInitialized)));
}

#[test]
fn test_is_authorized_before_init_returns_not_initialized() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);
    let emitter = Address::generate(&env);

    let result = client.try_is_authorized(&emitter);
    assert_eq!(result, Err(Ok(AuditTrailError::NotInitialized)));
}

#[test]
fn test_set_retention_period_before_init_returns_not_initialized() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);

    let result = client.try_set_retention_period(&(30 * 86400));
    assert_eq!(result, Err(Ok(AuditTrailError::NotInitialized)));
}

#[test]
fn test_prune_old_events_before_init_returns_not_initialized() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);

    let result = client.try_prune_old_events();
    assert_eq!(result, Err(Ok(AuditTrailError::NotInitialized)));
}

#[test]
fn test_record_event_before_init_returns_not_initialized() {
    let env = Env::default();
    let contract_id = env.register(AuditTrailContract, ());
    let client = AuditTrailContractClient::new(&env, &contract_id);
    let caller = Address::generate(&env);

    let event_type = String::from_str(&env, "TOKEN_MINTED");
    let primary_id = String::from_str(&env, "project-123");
    let event_data = String::from_str(&env, "{}");
    let tx_hash = BytesN::from_array(&env, &[0; 32]);

    let result = client.try_record_event(
        &caller,
        &event_type,
        &primary_id,
        &None,
        &event_data,
        &tx_hash,
    );
    assert_eq!(result, Err(Ok(AuditTrailError::NotInitialized)));
}

// ---------------------------------------------------------------------------
// Replay protection (issue #821)
// ---------------------------------------------------------------------------

fn record_sample(
    env: &Env,
    client: &AuditTrailContractClient,
    emitter: &Address,
    event_data: &str,
    tx_byte: u8,
) -> BytesN<32> {
    client.record_event(
        emitter,
        &String::from_str(env, "RETIREMENT"),
        &String::from_str(env, "credit-42"),
        &Some(String::from_str(env, "company-7")),
        &String::from_str(env, event_data),
        &BytesN::from_array(env, &[tx_byte; 32]),
    )
}

#[test]
fn test_identical_resubmit_returns_original_id_without_growing_state() {
    let (env, client, _admin, emitter) = setup();

    let original = record_sample(&env, &client, &emitter, "{\"qty\":5}", 0xAB);
    let count = client.get_event_count();
    let bytes = client.get_total_storage_bytes();
    let tip = client.get_chain_tip();
    let original_nonce = client.get_event(&original).unwrap().event_nonce;

    // Retry later (e.g. after an ambiguous failure): same content.
    env.ledger().set_timestamp(env.ledger().timestamp() + 30);
    let replay = record_sample(&env, &client, &emitter, "{\"qty\":5}", 0xAB);

    assert_eq!(replay, original);
    assert_eq!(client.get_event_count(), count);
    assert_eq!(client.get_total_storage_bytes(), bytes);
    assert_eq!(client.get_chain_tip(), tip);
    assert_eq!(
        client
            .get_events_by_entity(&String::from_str(&env, "credit-42"))
            .len(),
        1
    );
    assert_eq!(client.get_events_by_contract(&emitter).len(), 1);

    // The replay consumed no nonce: the next new event gets nonce + 1.
    let next = record_sample(&env, &client, &emitter, "{\"qty\":6}", 0xAB);
    assert_eq!(
        client.get_event(&next).unwrap().event_nonce,
        original_nonce.map(|n| n + 1)
    );
}

#[test]
fn test_replay_publishes_dup_evt() {
    use soroban_sdk::testutils::Events as _;
    use soroban_sdk::{Event as _, IntoVal, Symbol};

    let (env, client, _admin, emitter) = setup();
    let original = record_sample(&env, &client, &emitter, "{}", 0x01);
    let replay = record_sample(&env, &client, &emitter, "{}", 0x01);
    assert_eq!(replay, original);

    let all = env.events().all();
    let (_contract, topics, _data) = all.last().unwrap();
    let topic: Symbol = topics.get(0).unwrap().into_val(&env);
    assert_eq!(topic, Symbol::new(&env, "dup_evt"));

    let fingerprint = env.as_contract(&client.address, || {
        AuditTrailContract::derive_fingerprint(
            &env,
            &emitter,
            &String::from_str(&env, "RETIREMENT"),
            &String::from_str(&env, "credit-42"),
            Some(&String::from_str(&env, "company-7")),
            &String::from_str(&env, "{}"),
            &BytesN::from_array(&env, &[0x01; 32]),
        )
    });
    let expected = events::DuplicateEventSubmitted {
        event_id: original,
        fingerprint,
        emitter,
        timestamp: env.ledger().timestamp(),
    };
    // Compare as host vectors so the event data map is compared structurally.
    assert_eq!(
        soroban_sdk::vec![&env, all.last().unwrap()],
        soroban_sdk::vec![
            &env,
            (client.address.clone(), expected.topics(&env), expected.data(&env))
        ]
    );
}

#[test]
fn test_different_content_or_tx_hash_is_recorded_separately() {
    let (env, client, _admin, emitter) = setup();

    let base = record_sample(&env, &client, &emitter, "{}", 0x10);
    let other_tx = record_sample(&env, &client, &emitter, "{}", 0x11);
    let other_data = record_sample(&env, &client, &emitter, "{\"x\":1}", 0x10);

    // Same content from a different authorised emitter is its own record.
    let emitter_b = Address::generate(&env);
    client.authorize_emitter(&emitter_b);
    let other_emitter = record_sample(&env, &client, &emitter_b, "{}", 0x10);

    // Secondary entity presence is part of the fingerprint too.
    let no_secondary = client.record_event(
        &emitter,
        &String::from_str(&env, "RETIREMENT"),
        &String::from_str(&env, "credit-42"),
        &None,
        &String::from_str(&env, "{}"),
        &BytesN::from_array(&env, &[0x10; 32]),
    );

    let ids = [base, other_tx, other_data, other_emitter, no_secondary];
    for i in 0..ids.len() {
        for j in (i + 1)..ids.len() {
            assert_ne!(ids[i], ids[j]);
        }
    }
    assert_eq!(client.get_event_count(), 5);
}

#[test]
fn test_pruning_removes_fingerprint() {
    let (env, client, _admin, emitter) = setup();
    client.set_retention_period(&86400);

    env.ledger().set_timestamp(0);
    let original = record_sample(&env, &client, &emitter, "{}", 0x20);

    let fingerprint_key = env.as_contract(&client.address, || {
        DataKey::Fingerprint(AuditTrailContract::derive_fingerprint(
            &env,
            &emitter,
            &String::from_str(&env, "RETIREMENT"),
            &String::from_str(&env, "credit-42"),
            Some(&String::from_str(&env, "company-7")),
            &String::from_str(&env, "{}"),
            &BytesN::from_array(&env, &[0x20; 32]),
        ))
    });
    let stored: Option<BytesN<32>> = env.as_contract(&client.address, || {
        env.storage().persistent().get(&fingerprint_key)
    });
    assert_eq!(stored, Some(original.clone()));

    env.ledger().set_timestamp(172_801);
    assert_eq!(client.prune_old_events(), 1);

    let has_fingerprint = env.as_contract(&client.address, || {
        env.storage().persistent().has(&fingerprint_key)
    });
    assert!(!has_fingerprint);
    assert_eq!(client.get_event_count(), 0);

    // Once pruned, the same content is recorded as a brand-new event.
    let fresh = record_sample(&env, &client, &emitter, "{}", 0x20);
    assert_ne!(fresh, original);
    assert_eq!(client.get_event_count(), 1);
}


#[test]
fn emitter_no_state_change_error_exists() {
    assert_eq!(AuditTrailError::NoStateChange as u32, 50);
}
