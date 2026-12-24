use soroban_sdk::contracterror;

/// Errors defined for the Retirement Tracker contract.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ContractError {
    /// The caller is not authorized to perform this operation.
    NotAuthorized = 1,
    /// The specified token is not owned by the caller.
    TokenNotOwned = 2,
    /// The token has already been retired.
    TokenAlreadyRetired = 3,
    /// The provided token ID is invalid.
    InvalidTokenId = 4,
    /// The token burn operation failed.
    BurnFailed = 5,
    /// The contract must be initialized.
    ContractNotInitialized = 6,
    /// The event nonce has overflowed.
    EventNonceOverflow = 7,
    /// The contract has already been initialized.
    AlreadyInitialized = 8,
    /// The batch of token IDs (or transaction hashes) exceeds MAX_BATCH_SIZE.
    BatchTooLarge = 9,
    /// token_ids and tx_hashes have different lengths in a batch call.
    BatchLengthMismatch = 10,
    /// The provided retirement reason is empty/whitespace-only, exceeds
    /// MAX_REASON_LEN bytes, is not valid UTF-8, or contains control characters
    /// or Unicode line/paragraph separators.
    InvalidReason = 11,
    /// No matching contract or delay update is pending.
    NoPendingUpdate = 12,
    /// The configured timelock has not elapsed.
    TimeLockDelayNotMet = 13,
    /// A timelock delay below the 48-hour minimum was requested.
    InvalidTimeLockDelay = 14,
    /// Adding the delay to the current ledger timestamp would overflow.
    TimeLockTimestampOverflow = 15,
}
