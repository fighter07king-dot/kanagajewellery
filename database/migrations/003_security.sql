-- =====================================================================
--  Security: server-side sessions, sign-in history, lock & hour policies
-- =====================================================================

ALTER TABLE settings
  ADD COLUMN lock_minutes          int     NOT NULL DEFAULT 10 CHECK (lock_minutes BETWEEN 1 AND 240),
  ADD COLUMN session_idle_minutes  int     NOT NULL DEFAULT 30 CHECK (session_idle_minutes BETWEEN 5 AND 720),
  ADD COLUMN single_session        boolean NOT NULL DEFAULT true,
  ADD COLUMN staff_hours_from      time,
  ADD COLUMN staff_hours_to        time;

ALTER TABLE users ADD COLUMN password_changed_at timestamptz;

-- One row per sign-in. The browser only holds a random token in an HttpOnly cookie;
-- the database stores its SHA-256 hash, never the token itself.
CREATE TABLE sessions (
  id            bigserial PRIMARY KEY,
  token_hash    text NOT NULL UNIQUE,
  user_id       int  NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  ip            text NOT NULL DEFAULT '',
  user_agent    text NOT NULL DEFAULT '',
  locked        boolean NOT NULL DEFAULT false,  -- screen lock: only unlock / sign-out allowed
  ended_at      timestamptz,
  end_reason    text CHECK (end_reason IN ('logout','idle','expired','revoked','replaced','password_change','disabled','hours','lock_failed')),
  ended_by      int REFERENCES users(id)
);
CREATE INDEX sessions_active_idx  ON sessions(user_id) WHERE ended_at IS NULL;
CREATE INDEX sessions_created_idx ON sessions(created_at DESC);

-- Every sign-in attempt, successful or not. Append-only.
CREATE TABLE login_events (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  username    text NOT NULL,
  user_id     int REFERENCES users(id),
  counter     text,
  success     boolean NOT NULL,
  reason      text NOT NULL,
  ip          text NOT NULL DEFAULT '',
  user_agent  text NOT NULL DEFAULT '',
  session_id  bigint REFERENCES sessions(id),
  by_user     int REFERENCES users(id)
);
CREATE INDEX login_events_user_idx ON login_events(lower(username), at DESC);
CREATE INDEX login_events_ip_idx   ON login_events(ip, at DESC);
CREATE INDEX login_events_at_idx   ON login_events(at DESC);

CREATE TRIGGER login_events_locked      BEFORE UPDATE OR DELETE ON login_events FOR EACH ROW EXECUTE FUNCTION trg_locked();
CREATE TRIGGER login_events_no_truncate BEFORE TRUNCATE ON login_events FOR EACH STATEMENT EXECUTE FUNCTION trg_locked();

-- Sessions can only be touched (last seen) or ended once. History cannot be deleted or rewritten.
CREATE FUNCTION trg_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Sign-in history cannot be deleted'; END IF;
  IF OLD.ended_at IS NOT NULL THEN RAISE EXCEPTION 'This session has already ended'; END IF;
  IF (NEW.token_hash, NEW.user_id, NEW.created_at, NEW.expires_at, NEW.ip, NEW.user_agent)
     IS DISTINCT FROM (OLD.token_hash, OLD.user_id, OLD.created_at, OLD.expires_at, OLD.ip, OLD.user_agent) THEN
    RAISE EXCEPTION 'Sign-in history cannot be changed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sessions_guard       BEFORE UPDATE OR DELETE ON sessions FOR EACH ROW EXECUTE FUNCTION trg_session_guard();
CREATE TRIGGER sessions_no_truncate BEFORE TRUNCATE ON sessions FOR EACH STATEMENT EXECUTE FUNCTION trg_locked();

-- Closes sessions that timed out without anyone signing out (tab closed, power cut).
CREATE FUNCTION close_stale_sessions() RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int; idle int;
BEGIN
  SELECT session_idle_minutes INTO idle FROM settings WHERE id = 1;
  UPDATE sessions
     SET ended_at = least(expires_at, last_seen_at + make_interval(mins => idle)),
         end_reason = CASE WHEN expires_at <= last_seen_at + make_interval(mins => idle) THEN 'expired' ELSE 'idle' END
   WHERE ended_at IS NULL AND (expires_at < now() OR last_seen_at < now() - make_interval(mins => idle));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- True when non-admin staff may work right now (no hours set = always).
CREATE FUNCTION staff_hours_ok() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN staff_hours_from IS NULL OR staff_hours_to IS NULL THEN true
              WHEN staff_hours_from <= staff_hours_to THEN localtime BETWEEN staff_hours_from AND staff_hours_to
              ELSE localtime >= staff_hours_from OR localtime <= staff_hours_to END
    FROM settings WHERE id = 1
$$;
