# CarbonScribe Retirement Tracker
**Immutable On-Chain Carbon Retirement Ledger**

![Stellar](https://img.shields.io/badge/Stellar-Soroban-blue)
![Rust](https://img.shields.io/badge/Rust-Smart_Contract-orange)
![Contract](https://img.shields.io/badge/Role-Retirement_Proof-green)

The Retirement Tracker contract is CarbonScribe's finality layer for carbon offset usage. It retires credits by invoking burn logic on the carbon asset contract, then writes immutable retirement records for compliance, audit, and public proof.

## Key Capabilities

- Single and batch retirement flows
- Immutable retirement records per token id
- Entity-based retirement indexing for reporting
- Linked contract governance for upgradeable asset references
- Event emission with contract-scoped nonces for real-time compliance pipelines

## Table of Contents

1. [System Role](#system-role)
2. [Contract Architecture](#contract-architecture)
3. [Repository Structure](#repository-structure)
4. [Initialization Parameters](#initialization-parameters)
5. [Public Interface](#public-interface)
6. [Retirement Record Model](#retirement-record-model)
7. [Build and Test](#build-and-test)
8. [Testnet Deployment](#testnet-deployment)
9. [Security Notes](#security-notes)

## System Role

This contract finalizes offset lifecycle state:

1. Corporate or retiring entity authorizes retirement request.
2. Contract verifies token is not already retired.
3. Contract invokes carbon asset burn pathway.
4. Immutable retirement record is stored and indexed.
5. Event stream powers certificates, reporting, and transparency dashboards.

## Contract Architecture

```text
+---------------------------+
| Retiring Entity           |
+------------+--------------+
             |
             v
+---------------------------+
| Retirement Tracker        |
| - retire / batch_retire   |
| - retirement ledger       |
| - entity index            |
+------------+--------------+
             |
             v
+---------------------------+
| Carbon Asset Contract     |
| burn_token(token_id, from)|
+---------------------------+
```

## Repository Structure

```text
retirement_tracker/
|- src/
|  \- lib.rs              # retirement logic, records, events, admin controls
|- tests/
|  \- ...                 # test scenarios
\- Cargo.toml
```

## Initialization Parameters

```rust
initialize(env, admin, carbon_asset_contract)
```

- `admin`: authority for linked contract updates
- `carbon_asset_contract`: active carbon asset contract used for burn calls

## Public Interface

### Retirement Execution

```rust
retire(env, token_id, retiring_entity, reason)
retire_with_tx_hash(env, token_id, retiring_entity, reason, tx_hash)
batch_retire(env, token_ids, retiring_entity, reason)
batch_retire_with_tx_hashes(env, token_ids, retiring_entity, reason, tx_hashes)
```

- `retire`: executes one retirement with nonce fallback and returns the created record
- `retire_with_tx_hash`: executes one retirement with a caller-supplied actual transaction hash
- `batch_retire`: retires a batch (up to `MAX_BATCH_SIZE`) and returns a `BatchRetireResult` — `succeeded` holds the records that were retired, while `failed` holds a `(token_id, reason)` pair for every token that could not be retired. Each failure also emits a `RetirementFailedEvent`. Rejects the whole call with `BatchTooLarge` if the batch exceeds `MAX_BATCH_SIZE`.
- `batch_retire_with_tx_hashes`: same failure-reporting behavior as `batch_retire`, with caller-supplied transaction hashes. Additionally rejects with `BatchLengthMismatch` if `token_ids` and `tx_hashes` have different lengths.

### Ledger Queries

```rust
is_retired(env, token_id)
get_retirement_record(env, token_id)
get_retirements_by_entity(env, retiring_entity)
get_event_nonce(env)
```

### Admin Controls

```rust
propose_carbon_asset_contract(env, caller, new_contract)
execute_carbon_asset_update(env, caller)
cancel_carbon_asset_update(env, caller)
propose_time_lock_delay_update(env, caller, new_delay)
execute_time_lock_delay_update(env, caller)
cancel_time_lock_delay_update(env, caller)
get_time_lock_delay(env)
get_pending_carbon_update(env)
get_pending_delay_update(env)
get_admin(env)
get_carbon_asset_contract(env)
```

CarbonAsset contract replacements are proposed by the admin and only take
effect after the active timelock delay has elapsed (48 hours by default).
Pending replacements can be cancelled by the admin. Timelock changes use the
same propose/execute/cancel flow, with each delay proposal itself subject to
the current delay and a minimum delay of 48 hours.

## Retirement Record Model

Each `RetirementRecord` stores:

- token id
- retiring entity address
- ledger timestamp
- actual transaction hash when supplied
- contract-scoped event nonce
- optional reason string for reporting context (constrained by `MAX_REASON_LEN`)

This schema supports corporate disclosures, anti-double-counting checks, and public retirement proof.

### Reason Field Constraints

`reason` is stored permanently in persistent storage, so all retirement entry points (`retire`, `retire_with_tx_hash`, `batch_retire`, `batch_retire_with_tx_hashes`) enforce the following rules via `retire_internal`:

- **Maximum length:** `MAX_REASON_LEN = 256` bytes (checked before copying bytes from host memory).
- **Non-empty:** pass `None` when no reason is supplied; `Some("")` and whitespace-only strings are rejected.
- **Encoding:** must be valid UTF-8 (`soroban_sdk::String` holds uninterpreted bytes on the host).
- **No control characters:** rejects any Unicode control character (ASCII C0 `U+0000..=U+001F`, `DEL` `U+007F`, and C1 `U+0080..=U+009F`) as well as Unicode line/paragraph separators (`U+2028`, `U+2029`) to protect downstream PDF/CSV exports.
- **Error handling:** single-token calls return `ContractError::InvalidReason` (`11`); batch calls report `(token_id, RetirementFailureReason::InvalidReason)` per token and emit `RetirementFailedEvent` without writing ledger entries or consuming nonces. Valid reasons are stored unchanged.

## Event Uniqueness

The contract does not synthesize transaction hashes. When an integration has the actual transaction hash, it should call `retire_with_tx_hash` or `batch_retire_with_tx_hashes`. Otherwise, the contract records `tx_hash: None` and assigns a strictly increasing `event_nonce`.

`event_nonce` is stored in instance storage, increments only for successful retirement writes, and is included in both retirement records and retirement events. Off-chain indexers can use it for deterministic ordering and replay-safe uniqueness.

## Build and Test

```bash
cd contracts/retirement_tracker
cargo test
cargo build --target wasm32-unknown-unknown --release
```

## Testnet Deployment

```bash
cd contracts/retirement_tracker
soroban contract deploy \
  --wasm ../../target/wasm32-unknown-unknown/release/retirement_tracker.wasm \
  --source <IDENTITY_NAME> \
  --rpc-url https://soroban-testnet.stellar.org:443 \
  --network-passphrase "Test SDF Network ; September 2015"
```

Then call `initialize` with the deployed carbon asset contract address before retirement operations.

## Security Notes

- Retiring entity authentication is mandatory for retirement calls.
- Duplicate retirement is blocked by immutable ledger key checks.
- Admin-only linked contract updates reduce unauthorized redirection risk.
- Burn invocation plus retirement record write keeps retirement flow auditable.
