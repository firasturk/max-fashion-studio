-- Sign-in protection.
-- Wall one: wrong passwords and wrong codes are counted, and too many lock the door for a while.
CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- "pair:<email>|<ip>", "ip:<ip>", "email:<email>" or "code:<user id>"
  subject TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_attempts_subject ON login_attempts(subject, at);

-- Wall two: two-step verification with an authenticator app.
-- The secret is stored encrypted; totp_pending is a secret that was shown but not confirmed yet.
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_pending TEXT;
-- The last time step a code was accepted for, so one code never works twice.
ALTER TABLE users ADD COLUMN totp_last INTEGER;
-- JSON list of hashes of the one-time backup codes not used yet.
ALTER TABLE users ADD COLUMN backup_codes TEXT;

-- Browsers a person chose to trust: the code is not asked there again until the entry expires.
CREATE TABLE IF NOT EXISTS trusted_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS trusted_devices_user ON trusted_devices(user_id);

-- Where a session was opened from, for the list a person sees of their own sign-ins.
ALTER TABLE sessions ADD COLUMN ip TEXT;
ALTER TABLE sessions ADD COLUMN agent TEXT;
