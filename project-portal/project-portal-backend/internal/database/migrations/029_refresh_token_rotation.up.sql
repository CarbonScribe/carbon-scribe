CREATE TABLE used_refresh_tokens (
    jti_hash VARCHAR(64) PRIMARY KEY,
    session_id UUID NOT NULL REFERENCES user_sessions(id) ON DELETE CASCADE,
    used_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_used_refresh_tokens_session_id ON used_refresh_tokens(session_id);
