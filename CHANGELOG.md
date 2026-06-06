# Changelog

All notable changes to SNFX Online are documented here.
This project follows [Semantic Versioning](https://semver.org/) and [Conventional Commits](https://www.conventionalcommits.org/).

## [1.2.1](https://github.com/snfx-johaver/snfx-online/compare/v1.2.0...v1.2.1) (2026-06-06)


### Changed

* unify UI/UX with shared /ui/ design system ([a8e187c](https://github.com/snfx-johaver/snfx-online/commit/a8e187c30718b6932eb8f1105717287c86bfe15b))

## [1.2.0](https://github.com/snfx-johaver/snfx-online/compare/v1.1.1...v1.2.0) (2026-06-06)


### Added

* modernize theme system with 3-state light/dark/auto toggle ([9e1fd73](https://github.com/snfx-johaver/snfx-online/commit/9e1fd73e83204fd3768671977e8213765a4b7c03))

## [1.1.1](https://github.com/snfx-johaver/snfx-online/compare/v1.1.0...v1.1.1) (2026-06-06)

## [1.1.0] — 2026-06-06

### Changed

- **BREAKING:** Authentication moved from `users.json` to PostgreSQL `admin_users` table
- **BREAKING:** JSON dual-write (`DAL_DUAL_WRITE`, `DAL_PREFER_PG`) removed entirely
- Posts and users now read/write PostgreSQL only
- JSON files retained only for `content.json` and `settings.json`
- DAL rewritten: PG-only, no fallback

### Added

- `admin_users` table with bcrypt password storage
- `audit_log` table (append-only) tracking all admin actions
- Audit Trail panel in admin UI with filtering and pagination
- Migration script: `migrate/migrate-users.js`
- SQL migration: `migrate/002_auth_audit.sql`
- DAL functions: `users.getByUsername`, `verifyPassword`, `createUser`, `updatePassword`
- Audit logging on: login, credential change, content/settings/integrations updates, post CRUD, user management, TubeQR downloads
- Version info display in admin logs panel

### Removed

- `users.json` authentication
- `DAL_DUAL_WRITE` / `DAL_PREFER_PG` env vars
- JSON fallback for posts and users

## [1.0.0] — 2026-06-06

### Added

- Initial release: Node.js/Express backend with WebGL frontend
- PostgreSQL data access layer
- Redis/BullMQ job queue for social publishing
- Social module (LinkedIn, Instagram providers)
- Admin panel with dashboard, content editor, blog, integrations, logs
- Wake-word detection system (Frost)
- TubeQR app (YouTube downloader + QR generator)
- Microsoft OAuth2 PKCE login
- Rate limiting, CSRF protection, Helmet security headers
- `.env`-based configuration with `dotenv`
