# Keeper extension qualification image

This optional derived image adds Apache AGE 1.7.0 to the exact existing PostgreSQL image, `ghcr.io/immich-app/postgres:17-vectorchord0.5.3@sha256:de30761f0081f2adcdcdb3fdcfa2d53aa73badb3712f943bf84eaffc8fc706af` (observed local image ID `sha256:367ccaa403d9d03c16e1c9de1ccaa7ff460abdbb8fb6f4659c8a90e5d4ec1282`). The inherited pgvector 0.8.1 and VectorChord 0.5.3 files are not rebuilt or replaced. Only AGE is compiled from its pinned source commit; the runtime stage adds its library and SQL files without the build toolchain.

Build using this directory as the complete Docker context. The default base is pinned to the image digest above. Do not send the repository, `.env`, production configuration or credentials as build context.

This is **not** a production replacement or deployment instruction. It is derived from the exact installed base but must only be exercised with a new disposable `keeper_test_*` database, no production mounts, fixture credentials, and a private temporary data directory. Never attach a production database volume.

To qualify retained data compatibility, run `npm run test:keeper:image-compatibility -- --prepare` against a disposable database on the unmodified pinned base image. Stop that fixture container without removing its isolated data directory, restart it with the derived image, then run `npm run test:keeper:image-compatibility`. The two stages verify the same PostgreSQL 17.8 database, retained vector/VectorChord extension versions, a persisted synthetic VectorChord-indexed vector, and newly available AGE 1.7.0. Set `KEEPER_TEST_DATABASE_HOST` only when the disposable fixture's internal network hostname differs from the one in `KEEPER_TEST_DATABASE_URL`. This is fixture-data evidence only, not a restore test of production data or approval to cut over.

Installing an extension in the image is not the same as enabling it in a database. The test setup explicitly creates `age`, `vector`, and `vchord` in the disposable database and verifies their reported versions. AGE also requires its library loaded and the appropriate search path on each leased connection. The application must report unavailable graph or semantic capabilities rather than silently substitute keyword retrieval.

To qualify the refresh database stage, set `KEEPER_TEST_ALLOW_DISPOSABLE=yes` and `KEEPER_TEST_DATABASE_URL` to a disposable database named `keeper_test_*` on this PostgreSQL 17.8 AGE/pgvector image, then run `npm run test:keeper:refresh:postgres`. The harness installs only the pinned AGE and pgvector extensions in that guarded database, applies the real Keeper migrations, and feeds a synthetic complete UniFi receipt through the actual refresh runner, repository and AGE/pgvector extension service. It includes a post-commit lost-response recovery and idempotent replay, verifies current inventory state separately from remembered facts, runs an actual AGE traversal (with no fabricated relationships), performs pgvector indexing/retrieval with deterministic fixture embeddings, and rejects a truncated receipt before writes.

This is an explicitly injected database-stage adapter: it does not create an OpenClaw SDK identity, authenticate to Gateway, call UniFi, or test a scheduled process. Fixture embeddings qualify pgvector storage/retrieval only, not provider quality. Combine it only with separately collected native auth/source evidence; the combined results still do not qualify process ancestry, unattended scheduling, activation, or production cutover. The database guard never accepts a production database name.

`npm run test:keeper:composed` drives the shipped Keeper plugin tool factory over verified HTTPS into the actual native router and the existing OpenClaw read-token middleware, resolves a persisted active task/run owner, and exercises AGE and pgvector reads. It requires a `keeper_test_*` disposable database, fixture TLS key/certificate and CA, and a deterministic local embedding fixture. The fixture establishes transport, SQL, graph/vector behavior and owner denial; it does not establish live embedding quality, native SDK registration, or that a real Gateway turn supplied the persisted invocation identity.

## Read-only SQL role (Wave 3 preparation)

The canonical relational store is schema `keeper`. Migrations currently define
these 16 tables: `owners`, `entities`, `identities`, `observations`, `revisions`,
`live_state`, `operations`, `schema_version`, `concepts`, `relationship_types`,
`revision_embeddings` (only after the optional extension migration),
`graph_sync_state`, `content_work`, `content_candidates`,
`memory_review_candidates`, and `turn_proposals`. The table-level allowlist in
[`keeper-readonly-role.sql`](keeper-readonly-role.sql) is deliberately limited
to canonical records and vocabulary: `owners`, `entities`, `identities`,
`observations`, `revisions`, `live_state`, `concepts`, and `relationship_types`.
It does not grant access to operation receipts, review/proposal records,
embeddings, synchronization metadata, work queues, candidates, or schema
metadata. It also grants nothing outside `keeper`.

Keeper graph data is separate from those tables. Apache AGE installs in
`ag_catalog`, stores each graph in an AGE-generated graph schema, and exposes
queries through `ag_catalog.cypher`; pgvector installs in `public`.
`keeper_rebuild` is a separate staging ledger for graph rebuilds. Do not grant
the reader `USAGE`, table privileges, or function execution in those schemas:
SQL `SELECT` grants do not make AGE's Cypher interface a SELECT-only boundary.
Frost effect, approval, and other application receipt tables are also outside
the allowlisted schema; the database-wide preflight must confirm the role has
no effective privileges on them.
There is no row-level security in this policy; a reader can see every owner's
rows in the eight allowlisted tables.

The SQL file is a prepared transaction, **not an installer**. Apply only in
Wave 3 by the coordinator after the stock pre-install checkpoint and the
preflight below. Qualification uses disposable fixtures only. The owner
explicitly accepts the existing database `PUBLIC TEMPORARY` grant: leave it
unchanged. This role may create temporary objects; SELECT-only describes
persistent application data, not the entire session.

1. Verify the target is the intended database and inventory current ACLs,
   `PUBLIC` grants, object owners, role memberships, and per-owner default ACLs
   across the database, including schemas outside `keeper`. `PUBLIC` is
   effective for every role: a direct `REVOKE` from `keeper_readonly` cannot
   cancel a grant to `PUBLIC`. The template only resets `keeper`; if the reader
   has effective access to an application table outside the allowlist, including
   a receipt or approval table, the policy is not qualified. Removing existing
   `PUBLIC` rights can affect other consumers, so map and replace any intended
   access with explicit role grants before proceeding.
2. Use a dedicated login role:

   ```sql
   CREATE ROLE keeper_readonly LOGIN
     NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
   ```

   Do not make it the database, schema, table, sequence, or function owner. It
   must have no memberships in any role; `NOINHERIT` alone is insufficient
   because memberships can permit `SET ROLE` or other inherited access. Keep
   authentication material in the deployment's private secret mechanism, never
   in SQL, shell history, or this repository.
3. Review the transaction's `REVOKE` effects and each affected consumer before
   applying it. Owners retain implicit authority after ACL revocation. It
   removes database `CREATE` from the reader, grants it `CONNECT` and
   `TEMPORARY`, clears current Keeper schema/table/column/sequence/function
   grants to `PUBLIC` and the reader, and grants only schema `USAGE` and
   `SELECT` on the eight named tables. `PUBLIC TEMPORARY` is not revoked.
   The transaction aborts if effective application relation, column, sequence,
   routine or schema CREATE privileges, role attributes, membership or
   ownership violate its postflight. In particular, it does not silently
   revoke `PUBLIC` grants outside `keeper`: inspect and explicitly remediate
   any reported external grant, including receipt or approval access, before
   rerunning the whole transaction. Confirm the executing operator can revoke
   every relevant grant; PostgreSQL can warn instead of removing grants.
   It intentionally grants no future-object defaults.
4. For every role that creates Keeper objects, inspect `pg_default_acl` for
   global and schema-specific ACLs. Default ACLs belong to their creating
   role; schema-specific `REVOKE` entries do not cancel global default grants.
   Do not add a blanket default `SELECT` grant. Each future Keeper table or
   function must have unwanted `PUBLIC` and reader privileges revoked in the
   same migration transaction before commit, then be separately reviewed for
   inclusion in the allowlist. PostgreSQL's default `EXECUTE` on new functions
   is also `PUBLIC`, so treat new functions as a privilege review, not as
   harmless metadata.
5. Re-run `node tests/keeper-readonly-role.js` against its in-memory disposable
   PostgreSQL fixture after any Keeper schema change. It applies the real core
   migrations and checks successful allowlisted reads, denied excluded reads
   and writes, PUBLIC cleanup, non-owner and membership checks, and future-object
   default ACL behavior. It does not test production ACL state, AGE graph
   grants, deployment authentication, or an operator's migration roles. Before
   Wave 3, also inventory ownership of other object types and access to other
   databases, and resolve any unintended authority. The transaction checks the
   current database and named catalog object classes, not every PostgreSQL
   capability or future grant.

In Wave 3, execute the transaction with `psql -X -v ON_ERROR_STOP=1` against
the privately verified target, record the exit status, and verify as the actual
reader login: the eight allowed reads succeed; an INSERT, UPDATE, DELETE and
access to receipt and approval tables fail; `CONNECT` and `TEMPORARY` work and
database `CREATE` fails. Use safe read-only privilege checks for write denial
on live data; do not perform live write probes. Do not cut over the proxy on a
failed or incomplete check. Record pass/fail/not run without credentials.

The template does not remove grants in other schemas. Verify effective application-table
privileges (including privileges from `PUBLIC` and memberships) with a read-only
catalog check like this; it must return no rows. The transaction additionally
checks column-level privileges, writes and routine execution:

```sql
SELECT n.nspname, c.relname
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg_toast%'
  AND has_table_privilege('keeper_readonly', c.oid, 'SELECT')
  AND NOT (
    n.nspname = 'keeper'
    AND c.relname = ANY (ARRAY[
      'owners', 'entities', 'identities', 'observations', 'revisions',
      'live_state', 'concepts', 'relationship_types'
    ])
  );
```

Separately review executable `SECURITY DEFINER` routines in every accessible
application schema; `PUBLIC EXECUTE` on an unrelated routine is not removed by
the Keeper table allowlist. For a strict database-wide reader, require no
effective sequence privileges or `CREATE` privileges on application schemas.

These companion read-only checks must also return no rows:

```sql
SELECT n.nspname, c.relname
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE c.relkind = 'S'
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND (has_sequence_privilege('keeper_readonly', c.oid, 'USAGE')
    OR has_sequence_privilege('keeper_readonly', c.oid, 'SELECT')
    OR has_sequence_privilege('keeper_readonly', c.oid, 'UPDATE'));

SELECT n.nspname, p.oid::regprocedure
FROM pg_proc AS p
JOIN pg_namespace AS n ON n.oid = p.pronamespace
WHERE p.prosecdef
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg_toast%'
  AND has_function_privilege('keeper_readonly', p.oid, 'EXECUTE');

SELECT n.nspname
FROM pg_namespace AS n
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg_toast%'
  AND has_schema_privilege('keeper_readonly', n.oid, 'CREATE');
```

Use the following read-only catalog query to inspect explicit custom default
ACLs involving `PUBLIC` or this reader. A global entry has no schema name; the
query does not show PostgreSQL's built-in default function `EXECUTE` grant:

```sql
SELECT creator.rolname AS creator,
       COALESCE(ns.nspname, '<global>') AS schema,
       d.defaclobjtype AS object_type,
       CASE acl.grantee
         WHEN 0 THEN 'PUBLIC'
         ELSE acl.grantee::regrole::text
       END AS grantee,
       acl.privilege_type
FROM pg_default_acl AS d
JOIN pg_roles AS creator ON creator.oid = d.defaclrole
LEFT JOIN pg_namespace AS ns ON ns.oid = d.defaclnamespace
CROSS JOIN LATERAL aclexplode(d.defaclacl) AS acl
WHERE (d.defaclnamespace = 0 OR ns.nspname = 'keeper')
  AND (acl.grantee = 0 OR acl.grantee = 'keeper_readonly'::regrole)
ORDER BY creator.rolname, schema, object_type, grantee, privilege_type;
```
