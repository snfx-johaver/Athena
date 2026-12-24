CREATE OR REPLACE FUNCTION frost_effects_require_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.guard_hash IS NULL AND NEW.tool IN
    ('calendar.create', 'calendar.update', 'calendar.delete', 'mail.send', 'mail.rsvp',
     'mail.mutate', 'contacts.mutate', 'todo.mutate', 'microsoft.todo.native') THEN
    RAISE EXCEPTION 'Effect guard required for this tool' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS frost_effects_require_guard ON frost_effects;
CREATE TRIGGER frost_effects_require_guard BEFORE INSERT ON frost_effects
  FOR EACH ROW EXECUTE FUNCTION frost_effects_require_guard();
