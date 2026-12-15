-- Re-own current app records without renaming boards or rewriting evidence.
DO $$
DECLARE
  migration_key CONSTANT TEXT := 'frost-v4-persona-ownership';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM athena_board_migrations WHERE key = migration_key) THEN
    INSERT INTO frost_agents
      (key, name, tagline, accent_color, image_url, sort_order, visible, runtimes, tools, role_key, presentation)
    SELECT DISTINCT ON (mapping.new_key)
      mapping.new_key, upper(mapping.new_key), source.tagline, source.accent_color,
      '/images/agents/' || mapping.new_key || '.png', source.sort_order,
      source.visible, source.runtimes, source.tools, mapping.new_key, source.presentation
    FROM frost_agents source
    JOIN (VALUES ('sentinel', 'grid'), ('echo', 'grid'), ('curator', 'hearth'),
      ('aureus', 'hearth'), ('pulse', 'hearth'), ('envoy', 'atlas'))
      AS mapping(old_key, new_key) ON source.key = mapping.old_key
    ORDER BY mapping.new_key, source.sort_order, source.key
    ON CONFLICT (key) DO NOTHING;

    WITH mapping(old_key, new_key) AS (
      VALUES ('sentinel', 'grid'), ('echo', 'grid'), ('curator', 'hearth'),
        ('aureus', 'hearth'), ('pulse', 'hearth'), ('envoy', 'atlas')
    ), members AS (
      SELECT source.*, COALESCE(mapping.new_key, source.key) AS target_key
      FROM frost_agents source LEFT JOIN mapping ON mapping.old_key = source.key
    )
    UPDATE frost_agents target SET
      tools = COALESCE((SELECT jsonb_agg(DISTINCT item)
        FROM members CROSS JOIN LATERAL jsonb_array_elements(COALESCE(members.tools, '[]')) item
        WHERE members.target_key = target.key), '[]'::jsonb),
      runtimes = '["openclaw"]'::jsonb,
      name = upper(target.key), role_key = target.key
    WHERE target.key IN ('grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper');

    UPDATE frost_agents source SET visible = FALSE, role_key = mapping.new_key
    FROM (VALUES ('sentinel', 'grid'), ('echo', 'grid'), ('curator', 'hearth'),
      ('aureus', 'hearth'), ('pulse', 'hearth'), ('envoy', 'atlas'))
      AS mapping(old_key, new_key)
    WHERE source.key = mapping.old_key;

    UPDATE frost_boards board SET agent_key = mapping.new_key
    FROM (VALUES ('sentinel', 'grid'), ('echo', 'grid'), ('curator', 'hearth'),
      ('aureus', 'hearth'), ('pulse', 'hearth'), ('envoy', 'atlas'))
      AS mapping(old_key, new_key)
    WHERE board.agent_key = mapping.old_key;

    UPDATE knowledge_documents document SET agent_key = mapping.new_key
    FROM (VALUES ('sentinel', 'grid'), ('echo', 'grid'), ('curator', 'hearth'),
      ('aureus', 'hearth'), ('pulse', 'hearth'), ('envoy', 'atlas'))
      AS mapping(old_key, new_key)
    WHERE document.agent_key = mapping.old_key AND document.source_system = 'openclaw'
      AND document.trust_domain = 'private';

    -- Action envelopes, publication snapshots and native task/session identities
    -- remain immutable. A former owner's approval must not become a new grant.
    INSERT INTO athena_board_migrations(key) VALUES (migration_key);
  END IF;
END $$;
