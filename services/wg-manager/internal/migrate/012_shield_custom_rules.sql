-- 012_shield_custom_rules.sql
-- Per-account custom Veritas Shield allow/block rules (zero-cost features
-- plan, item 6). Rules are settings the user typed, not DNS lookups.
-- Idempotent: safe to apply on every start.
CREATE TABLE IF NOT EXISTS shield_custom_rules (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    TEXT NOT NULL,
  domain     TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('allow', 'block')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, domain)
);

CREATE INDEX IF NOT EXISTS shield_custom_rules_user_id_idx
  ON shield_custom_rules (user_id);
