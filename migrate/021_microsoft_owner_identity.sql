CREATE TABLE IF NOT EXISTS microsoft_owner_auth_generation (
  singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
  generation INTEGER NOT NULL CHECK (generation > 0)
);

CREATE TABLE IF NOT EXISTS microsoft_owner_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  principal TEXT NOT NULL UNIQUE CHECK (principal ~ '^microsoft:[0-9a-f]{64}$')
);

CREATE TABLE IF NOT EXISTS microsoft_owner_legacy_sessions (
  session_hash TEXT PRIMARY KEY CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  owner_id UUID NOT NULL REFERENCES microsoft_owner_identities(id),
  session_created_at BIGINT NOT NULL CHECK (session_created_at > 0),
  generation INTEGER NOT NULL CHECK (generation > 0)
);

DO $$
DECLARE
  installed INTEGER;
  legacy RECORD;
  owner UUID;
BEGIN
  INSERT INTO microsoft_owner_auth_generation(singleton, generation)
    VALUES (true, 1) ON CONFLICT (singleton) DO NOTHING RETURNING generation INTO installed;
  IF installed IS NOT NULL THEN
    LOCK TABLE admin_users IN SHARE MODE;
    PERFORM 1 FROM instance_settings WHERE scope='system' AND setting_key='settings' FOR SHARE;
    FOR legacy IN
      SELECT u.sid, u.sess->>'userId' AS principal, (u.sess->>'createdAt')::bigint AS created_at
      FROM user_sessions u
      JOIN instance_settings s ON s.scope='system' AND s.setting_key='settings'
      WHERE u.expire > clock_timestamp() AND u.sess->>'authenticated'='true'
        AND COALESCE(u.sess->>'mustChangeCredentials','false')='false'
        AND u.sess->>'userId' ~ '^microsoft:[0-9a-f]{64}$'
        AND json_typeof(u.sess->'microsoftIdentity')='object'
        AND u.sess->>'linkedAdminId' IS NULL AND u.sess->>'credentialVersion' IS NULL
        AND u.sess->>'microsoftOwnerGeneration' IS NULL
        AND COALESCE(s.value #>> '{integrations,msClientId}','') <> ''
        AND COALESCE(s.value #>> '{integrations,msAllowedEmail}','') <> ''
        AND lower(btrim(u.sess->>'username'))=lower(btrim(s.value #>> '{integrations,msAllowedEmail}'))
        AND to_timestamp((CASE WHEN u.sess->>'createdAt' ~ '^[0-9]{1,14}$'
          THEN (u.sess->>'createdAt')::double precision END) / 1000) >= s.updated_at
        AND to_timestamp((CASE WHEN u.sess->>'createdAt' ~ '^[0-9]{1,14}$'
          THEN (u.sess->>'createdAt')::double precision END) / 1000)
          BETWEEN clock_timestamp() - interval '24 hours' AND clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM admin_users a, jsonb_array_elements(a.allowed_emails) entry
          WHERE lower(btrim(entry->>'email'))=lower(btrim(u.sess->>'username')))
      FOR SHARE OF u
    LOOP
      INSERT INTO microsoft_owner_identities(principal) VALUES (legacy.principal)
        ON CONFLICT (principal) DO UPDATE SET principal=EXCLUDED.principal RETURNING id INTO owner;
      INSERT INTO microsoft_owner_legacy_sessions(session_hash,owner_id,session_created_at,generation)
        VALUES (encode(sha256(convert_to(legacy.sid,'UTF8')),'hex'),owner,legacy.created_at,installed)
        ON CONFLICT (session_hash) DO NOTHING;
    END LOOP;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION advance_microsoft_owner_auth_generation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.scope = 'system' AND OLD.setting_key = 'settings')
      AND (TG_OP = 'DELETE' OR NEW.scope <> OLD.scope OR NEW.setting_key <> OLD.setting_key
        OR NEW.value #>> '{integrations,msClientId}' IS DISTINCT FROM OLD.value #>> '{integrations,msClientId}'
        OR NEW.value #>> '{integrations,msAllowedEmail}' IS DISTINCT FROM OLD.value #>> '{integrations,msAllowedEmail}') THEN
    UPDATE microsoft_owner_auth_generation SET generation = generation + 1 WHERE singleton = true;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS microsoft_owner_auth_generation_update ON instance_settings;
CREATE TRIGGER microsoft_owner_auth_generation_update
AFTER UPDATE OR DELETE ON instance_settings
FOR EACH ROW EXECUTE FUNCTION advance_microsoft_owner_auth_generation();

CREATE OR REPLACE FUNCTION advance_microsoft_owner_link_generation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  old_emails JSONB := '[]'::jsonb;
  new_emails JSONB := '[]'::jsonb;
  global_email TEXT;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_emails := COALESCE(OLD.allowed_emails, '[]'::jsonb); END IF;
  IF TG_OP <> 'DELETE' THEN new_emails := COALESCE(NEW.allowed_emails, '[]'::jsonb); END IF;
  IF old_emails IS DISTINCT FROM new_emails THEN
    SELECT lower(btrim(value #>> '{integrations,msAllowedEmail}')) INTO global_email
      FROM instance_settings WHERE scope = 'system' AND setting_key = 'settings';
    IF global_email <> '' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(old_emails || new_emails) entry
      WHERE lower(btrim(entry->>'email')) = global_email
    ) THEN
      UPDATE microsoft_owner_auth_generation SET generation = generation + 1 WHERE singleton = true;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS microsoft_owner_link_generation_update ON admin_users;
CREATE TRIGGER microsoft_owner_link_generation_update
AFTER INSERT OR DELETE OR UPDATE OF allowed_emails ON admin_users
FOR EACH ROW EXECUTE FUNCTION advance_microsoft_owner_link_generation();
