-- Run explicitly, after the per-table migration. Never part of app initialization.
CREATE TABLE IF NOT EXISTS bridge_tablets (
  device_hash text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  event_id text REFERENCES bridge_stages(id) ON DELETE SET NULL,
  device_key text,
  device_label text,
  movement_size integer,
  lease uuid,
  last_seen timestamptz,
  UNIQUE (event_id, device_key)
);
