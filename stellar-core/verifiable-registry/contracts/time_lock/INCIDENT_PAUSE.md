# Incident pause switch

The `time_lock` contract has an admin-controlled pause for incident response (issue #931). It works like `buffer_pool`'s `ContractPaused` switch, so operators have the same lever on both contracts.

## Why

`release_if_eligible` and `batch_release` are permissionless: anyone can call them once a lock has expired. If there is a bug in the eligibility logic, or the carbon asset contract is compromised, nothing could stop releases. `lock_credit` would also keep accepting new locks during an investigation. Pausing stops these paths until the incident is understood.

## Functions

| Function | Who | Effect |
|---|---|---|
| `pause(caller, reason)` | admin | Sets the pause and emits a `paused` event with `paused_by`, `reason` and `paused_at`. Calling it again while paused is allowed and emits a new event, so you can record an updated reason. |
| `unpause(caller)` | admin | Clears the pause and emits an `unpaused` event with `unpaused_by` and `unpaused_at`. |
| `is_paused()` | anyone | Returns whether the pause is active. |

`caller` must be the current admin (otherwise `Unauthorized`) and must authorize the call. Before `initialize`, both return `NotInitialized`.

## What the pause blocks

| Function | While paused |
|---|---|
| `lock_credit` | **Fails** with `TimeLockError::ContractPaused` (16) |
| `release_if_eligible` | **Fails** with `ContractPaused` |
| `batch_release` | **Fails** with `ContractPaused`, checked before batch validation |
| `force_release` (admin) | **Still works**, see below |
| `prune_expired`, `batch_prune_expired` | Still work; they move no tokens |
| Admin configuration (`unpause`, `set_ttl`, `set_validate_vintage`, `propose_admin`, `accept_admin`, `set_admin`) | Still work |
| Reads (`get_lock_status`, `get_all_locked`, `get_record_count`, `get_tokens_locked_until`, `get_ttl_config`, `get_admin`, `get_pending_admin`, `get_max_batch_size`, `version`, `is_paused`) | Still work |

A paused call fails without side effects: no token transfer, no change to lock records, no events.

### Decision: `force_release` stays available while paused

`force_release` already requires the admin's authorization. Keeping it available lets the admin deliberately return specific credits during an incident, for example to a holder whose credit is caught up in the investigation, while the permissionless paths stay frozen. Blocking it would leave the admin with no way to move any credit until the contract is unpaused.

## Runbook

1. **Pause**, with a reason you can find again later (for example, an incident ID):
   ```bash
   stellar contract invoke --id <TIME_LOCK_ID> --source <ADMIN> -- \
     pause --caller <ADMIN_ADDRESS> --reason "INC-123: investigating release eligibility"
   ```
2. **Confirm**: `is_paused` returns `true`, and the `paused` event shows the reason.
3. **Investigate.** Reads keep working. Use `force_release` for any credit that must be returned before the fix.
4. **Unpause** once fixed:
   ```bash
   stellar contract invoke --id <TIME_LOCK_ID> --source <ADMIN> -- \
     unpause --caller <ADMIN_ADDRESS>
   ```

Locks that expired during the pause are not lost. Keepers can release them with `release_if_eligible` / `batch_release` once the contract is unpaused.

## Storage

The flag is stored in instance storage under `DataKey::Paused` (bool). If the key is absent, the contract is not paused, so contracts deployed before this change start unpaused.

## Tests

See the `Incident pause switch (#931)` section of the test module in `src/lib.rs`. It covers:
- pausing and unpausing, with their events;
- admin authorization, rejection of non-admins, and calls before `initialize`;
- each guarded function failing while paused and working again after unpause;
- `force_release` while paused;
- read functions while paused;
- re-pausing with an updated reason.
