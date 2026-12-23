-- 011_peer_persistent.sql
-- Kept with the docker-init migration copies. Runtime migrations are in
-- internal/migrate and are authoritative for an existing installation.
ALTER TABLE peers ADD COLUMN IF NOT EXISTS is_persistent BOOLEAN NOT NULL DEFAULT false;
