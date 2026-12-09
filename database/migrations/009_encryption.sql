-- 009: remember whether each sign-in came over an encrypted (https) connection,
-- so the owner can see on the Security page if any counter is still using plain http.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS secure boolean NOT NULL DEFAULT false;

-- The flag is part of the sign-in history and cannot be changed afterwards.
CREATE OR REPLACE FUNCTION trg_session_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Sign-in history cannot be deleted'; END IF;
  IF OLD.ended_at IS NOT NULL THEN RAISE EXCEPTION 'This session has already ended'; END IF;
  IF (NEW.token_hash, NEW.user_id, NEW.created_at, NEW.expires_at, NEW.ip, NEW.user_agent, NEW.secure)
     IS DISTINCT FROM (OLD.token_hash, OLD.user_id, OLD.created_at, OLD.expires_at, OLD.ip, OLD.user_agent, OLD.secure) THEN
    RAISE EXCEPTION 'Sign-in history cannot be changed';
  END IF;
  RETURN NEW;
END $$;
