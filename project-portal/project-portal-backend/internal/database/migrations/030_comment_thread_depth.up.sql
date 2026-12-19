-- Depth itself is added by GORM AutoMigrate from the Comment struct tag;
-- this guards the column for environments that run this migration first.
ALTER TABLE comments ADD COLUMN IF NOT EXISTS depth INTEGER NOT NULL DEFAULT 0;

-- Backfill depth for comments created before threading depth was tracked,
-- by walking each comment's parent chain (root = 0).
WITH RECURSIVE comment_depth AS (
    SELECT id, 0 AS depth
    FROM comments
    WHERE parent_id IS NULL

    UNION ALL

    SELECT c.id, cd.depth + 1
    FROM comments c
    JOIN comment_depth cd ON c.parent_id = cd.id::text
)
UPDATE comments
SET depth = comment_depth.depth
FROM comment_depth
WHERE comments.id = comment_depth.id
  AND comments.depth IS DISTINCT FROM comment_depth.depth;
