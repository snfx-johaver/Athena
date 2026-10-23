# Keeper extension rehearsal

This optional image supplies Apache AGE 1.7.0 for PostgreSQL 17 and pgvector 0.8.1 for real extension acceptance tests. Both sources are pinned to commits and compiled against the same PostgreSQL major version. The runtime stage contains the extension libraries and SQL, not the build toolchain.

Build using this directory as the complete Docker context. Do not send the repository, `.env`, production configuration or credentials as build context. Resolve `POSTGRES_IMAGE` to an approved digest when reproducing a build; a floating major tag alone is not a deployment receipt.

This is **not a replacement image for the live PostgreSQL service**. The existing installation has its own image, data volumes and extension dependencies, including VectorChord software. This rehearsal image does not preserve those dependencies. Replacing the live image with it can prevent that database from starting. Production extension packaging, backup/restore verification and explicit cutover approval remain separate requirements.

Run only against a new disposable database named `keeper_test_*`, with fixture credentials, no production mounts and a private temporary data directory. Bind any published port to loopback only. Prefer an internal Docker network and an SSH tunnel for local test access; remove the container, tunnel and its exact temporary paths after qualification. Never attach a production database volume.

Installing an extension in the image is not the same as enabling it in a database. The acceptance setup must explicitly create `age` and `vector` in the disposable database and verify their reported versions. AGE also requires its library loaded and the appropriate search path on each leased connection. The application must report unavailable graph or semantic capabilities rather than silently substitute keyword retrieval.

Deterministic fixture vectors verify SQL ranking, model/dimension checks, provenance and owner isolation. They do not establish that a live embedding provider is configured, reachable or producing useful semantic results.
