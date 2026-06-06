# Changelog

All notable changes to SNFX Online are documented here.
This project follows [Semantic Versioning](https://semver.org/) and [Conventional Commits](https://www.conventionalcommits.org/).

## [3.0.2](https://github.com/snfx-johaver/snfx-online/compare/v3.0.1...v3.0.2) (2026-06-06)


### Fixed

* update site deployment fixes ([f5ca489](https://github.com/snfx-johaver/snfx-online/commit/f5ca489f8d187b62079cfe9ea363cf7d98851943))

## [3.0.1](https://github.com/snfx-johaver/snfx-online/compare/v3.0.0...v3.0.1) (2026-06-06)


### Added

- Audit Trail delete controls for single entries and full clearing.
- WYSIWYG Social Scheduler editor with failed/scheduled post diagnostics and edit/retry/delete actions.
- Top navigation controls in the blog reader overlay.

### Changed

- Redis queue status now uses persisted admin settings across dashboard, integrations, and scheduling backend.
- Google Analytics is managed only from Integrations.
- Admin AI integration label is now LocalAI & Ollama.

### Fixed

* force TubeQR downloads to mp4 and mp3 ([ccefee4](https://github.com/snfx-johaver/snfx-online/commit/ccefee432155886b97293bbe0d733337180c56f4))
- Light-mode contact icon visibility.
- Mobile Systems carousel tile overlap.
- Pagination and sticky save button visibility in admin panels.

## [3.0.0](https://github.com/snfx-johaver/snfx-online/compare/v1.2.1...v3.0.0) (2026-06-06)


### ⚠ BREAKING CHANGES

* modernize WebGL admin and systems carousel

### Added

* modernize WebGL admin and systems carousel ([646c70a](https://github.com/snfx-johaver/snfx-online/commit/646c70af8304fffbd52dd61978b1f39c0f6d9193))

## [2.0.0] — 2026-06-06

### Breaking Changes

- **Admin is now full WebGL** — same Three.js renderer/scene as main site renders behind admin panels
- **Texture path changed** — `/model-texture/` removed; textures now served from `/images/`
- **CSS architecture** — admin.css rewritten with glass-morphism, transparent backgrounds, and loader styles

### Added

- WebGL 3D scene on admin pages (canvas, loader, glass-morphism overlays)
- Mobile hamburger menu for admin sidebar (slide-in from left at ≤768px)
- Adaptive FPS monitoring with automatic quality presets (high/medium/low)
- Skip-to-content link for keyboard/screen reader accessibility
- `prefers-reduced-motion` CSS kill-switch (disables all animations)
- Scene.js renders single static frame when reduced motion is preferred
- Keyboard Escape closes mobile menus (main site + admin)
- `aria-expanded` toggling on menu buttons
- `aria-hidden="true"` on WebGL canvas elements
- 480px breakpoint for small phone screens
- Touch targets bumped to 44px minimum on mobile
- Animation module architecture (`/ui/animations/`) — ES modules for bubbles, snowflakes, jellyfish, helix, particle swirl
- Helix configuration docs (VISUAL-ONLY, no audio reactivity)
- Particle swirl configuration docs (AUDIO-REACTIVE)

### Changed

- Digital Spine (helix) is now visual-only — audio reactivity removed from helix rotation/brightness
- SpineFlowParticles remain the only audio-reactive element (responds to `audioHigh`)
- Sidebar uses glass-morphism (`backdrop-filter: blur(16px)`) with transparent background
- Login container uses glass-morphism over WebGL scene
- Admin layout uses `z-index` layering over fixed WebGL canvas
- Admin responsive: sidebar slides off-canvas on mobile instead of collapsing to 60px icons
- Docker build context changed to repo root (Deployment/Dockerfile references `..`)
- `.dockerignore` updated: excludes wakeword/, tests/, bin/, .env files

### Fixed

- CSRF token race condition: explicit `session.save()` before responding
- Admin double-login issue: session persists correctly after `session.regenerate()`
- admin.css encoding corruption (PowerShell UTF-8 garbling) — file rewritten cleanly
- Texture preview in admin settings now uses `/images/` path

### Removed

- `/public/model-texture/` directory (files moved to `/public/images/`)
- Audio reactivity from DigitalSpine class (helix no longer reacts to music)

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
