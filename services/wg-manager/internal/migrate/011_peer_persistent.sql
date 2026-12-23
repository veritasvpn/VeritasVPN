-- 011_peer_persistent.sql
-- Router and other manually imported WireGuard configs (created from the
-- account page generator) are persistent: stale-peer cleanup must not expire
-- them. Only the server sets this column, from the explicit "persistent"
-- create flag. It is never inferred from client display metadata such as
-- device_platform. Persistent peers still count toward the plan device limit.
ALTER TABLE peers ADD COLUMN IF NOT EXISTS is_persistent BOOLEAN NOT NULL DEFAULT false;
