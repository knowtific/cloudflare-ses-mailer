-- API keys issued to projects. Only the SHA-256 hash of a key is stored.
CREATE TABLE api_keys (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  key_hash      TEXT NOT NULL UNIQUE,
  key_prefix    TEXT NOT NULL,
  -- Optional comma-separated list of allowed from domains/addresses; NULL = ALLOWED_FROM_DOMAINS.
  allowed_from  TEXT,
  daily_limit   INTEGER NOT NULL DEFAULT 500,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at  TEXT,
  revoked_at    TEXT
);

-- One row per send attempt.
CREATE TABLE send_log (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  key_id           TEXT,
  source           TEXT NOT NULL,
  idempotency_key  TEXT,
  from_addr        TEXT NOT NULL,
  to_addrs         TEXT NOT NULL,
  subject          TEXT NOT NULL,
  status           TEXT NOT NULL, -- pending | sent | failed
  ses_message_id   TEXT,
  error            TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX send_log_source_created ON send_log (source, created_at);
CREATE INDEX send_log_created ON send_log (created_at);
CREATE UNIQUE INDEX send_log_idempotency ON send_log (source, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
