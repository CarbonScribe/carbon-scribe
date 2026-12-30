use soroban_sdk::contracterror;

/// Errors defined for the Audit Trail contract (issue #520).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum AuditTrailError {
    /// initialize() was called more than once.
    AlreadyInitialized = 1,
    /// A state-mutating or storage-reading entrypoint was called before
    /// initialize().
    NotInitialized = 2,
    /// The caller is not on the authorized-emitters allowlist.
    EmitterNotAuthorized = 3,
    /// event_data exceeds MAX_EVENT_PAYLOAD_SIZE.
    PayloadTooLarge = 4,
    /// The derived event ID is already present in persistent storage.
    EventIdCollision = 5,
    /// The per-contract event nonce cannot be incremented further.
    EventNonceExhausted = 6,
    /// event_type is not one of the canonical audit event types.
    UnknownEventType = 7,
    /// Authorization state already matches the requested value.
    NoStateChange = 50,
}
