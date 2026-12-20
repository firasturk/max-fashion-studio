-- Model library: one profile per real model (source photos, a face sheet and a body sheet).
-- A batch can name a profile, and the outfit from each upload is then worn by that model.
CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'women',
  -- The model's own hair in a few words, shown beside the profile.
  hair TEXT NOT NULL DEFAULT '',
  -- JSON list of storage keys of the photos the sheets were built from.
  photos TEXT NOT NULL DEFAULT '[]',
  face_key TEXT,
  body_key TEXT,
  error TEXT,
  -- Who confirmed that the model agreed in writing, and when.
  consent_by TEXT NOT NULL,
  consent_at INTEGER NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
