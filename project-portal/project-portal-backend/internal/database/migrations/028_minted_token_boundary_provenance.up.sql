-- Preserve the exact registered boundary representation used for each mint.
ALTER TABLE minted_tokens
    ADD COLUMN IF NOT EXISTS boundary_id UUID,
    ADD COLUMN IF NOT EXISTS boundary_version INTEGER,
    ADD COLUMN IF NOT EXISTS canonical_boundary BYTEA;
