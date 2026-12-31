BEGIN;

REVOKE ALL ON SCHEMA keeper FROM PUBLIC, keeper_readonly;
REVOKE ALL ON ALL TABLES IN SCHEMA keeper FROM PUBLIC, keeper_readonly;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA keeper FROM PUBLIC, keeper_readonly;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA keeper FROM PUBLIC, keeper_readonly;

GRANT USAGE ON SCHEMA keeper TO keeper_readonly;
GRANT SELECT ON TABLE
  keeper.owners,
  keeper.entities,
  keeper.identities,
  keeper.observations,
  keeper.revisions,
  keeper.live_state,
  keeper.concepts,
  keeper.relationship_types
TO keeper_readonly;

COMMIT;
