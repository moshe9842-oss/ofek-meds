-- Tracks imported sheet rows so the Sheets -> Postgres migration is idempotent.
CREATE TABLE IF NOT EXISTS migration_import_keys (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, key)
);
