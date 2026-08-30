-- 004: per-session capability tokens
-- A cryptographically random token is generated when a session is
-- created. Only its SHA-256 hash is stored on the server. The token
-- grants the holder the right to read or finish that single session
-- via the public endpoints; sequential session ids alone are no
-- longer sufficient. Admin sessions retain full access via cookie.
ALTER TABLE sessions ADD COLUMN session_token_hash TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_sessions_token_hash
ON sessions(session_token_hash);