-- Operator-run only, after a verified restorable checkpoint and writer quiescence.
BEGIN;
LOCK TABLE keeper.turn_proposals IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM keeper.turn_proposals
    WHERE source_agent NOT IN ('frost-mind', 'frost')
  ) THEN
    RAISE EXCEPTION 'Keeper proposal source_agent contains an unexpected identity';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM keeper.turn_proposals old
    JOIN keeper.turn_proposals current
      ON current.owner = old.owner
      AND current.source_session = old.source_session
      AND current.source_turn = old.source_turn
      AND current.claim = old.claim
      AND current.confidence = old.confidence
    WHERE old.source_agent = 'frost-mind' AND current.source_agent = 'frost'
  ) THEN
    RAISE EXCEPTION 'Keeper proposal identity collision; no rows changed';
  END IF;
END $$;

ALTER TABLE keeper.turn_proposals DROP CONSTRAINT turn_proposals_source_agent_check;
UPDATE keeper.turn_proposals SET source_agent = 'frost' WHERE source_agent = 'frost-mind';
ALTER TABLE keeper.turn_proposals ADD CONSTRAINT turn_proposals_source_agent_check CHECK (source_agent = 'frost');
COMMIT;
