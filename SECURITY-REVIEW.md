# Repository sharing review

Date: 2026-10-11. Scope: read-only review for private keys, credentials and
sensitive information before sharing the repository.

## Result

No confirmed private keys or production credentials were found. Internal
infrastructure details and personal contact/profile information are committed,
so the repository is not privacy-clean. This is not an unconditional
certification that every asset is free of sensitive information.

| # | Severity | File | Lines | Finding | Confidence |
|---|----------|------|-------|---------|------------|
| 1 | Low | `data/settings.json` | 27, 32, 37, 55, 57 | Private-network service addresses expose internal infrastructure. Present in the current tree and reachable history. | 10/10 |
| 2 | Low | `.env.example` | 179, 208, 210, 213, 225, 280 | Deployment-specific private-network endpoints and NAS paths. Credential fields are placeholders or empty. | 10/10 |
| 3 | Low | `data/content.json` | 60, 65, 70, 84, 88 | Internal infrastructure links, personal contact information and a social-profile reference. Website authentication does not protect committed configuration from repository readers. Contact information appears intentionally public-facing. | 10/10 |

These locations are representative: deployment scripts and release documents
also contain internal topology. Sensitive values are deliberately not copied
into this report. Lines were measured during the review against the current
checkout, not inferred from another branch.

## Credential assessment

- No recognized RSA, EC, OpenSSH or PGP private-key material was detected.
- No production-looking provider tokens, credential-bearing connection URLs,
  signed links or literal configuration passwords survived contextual review.
- Historical token-shaped CI probe content was verified as synthetic, with a
  repeated-character body in local checkpoint refs; it was not classified as
  a credential leak.
- Example passwords, test credentials, redaction strings, runtime expressions
  and public OAuth client identifiers were not classified as secrets.
- Credential validity was not tested against external services. Repository
  contents were not submitted to external scanning services.

## References and coverage

- Initial checkout: `6b69fa1eab6b7dff21918fb861c0761d1c5b578e`.
- Checkout after the concurrent AI-routing fix:
  `ccab3be4fa8c69f4237ee57a16c50f5a593eb69a`.
- Local `main` and `origin/main`:
  `acdd5dcbee68f1d69d9a1cadaee797c9b508fca1`.
- History enumeration: `git rev-list --objects --all`, including local
  branches, remote-tracking refs, tags, stash and checkpoint refs.
- Final measured scope: 2,708 refs, 3,606 reachable commits, 7,074 unique blobs,
  totaling 1,111,946,721 bytes. Concurrent commits did not change the measured
  unique-blob count or total bytes.
- Current committed tree: 804 files. The existing offline scanner checked
  661 worktree text files and exited zero. In-memory generated RSA private-key
  and synthetic GitHub-token controls correctly failed; the permitted test
  fixture passed.
- Local detectors scanned every reachable blob. Expanded contextual checks
  covered 6,861 text blobs. They excluded 167 lines longer than 8,192 bytes;
  those lines remained covered by raw signature scans.
- No untracked files were present at measurement. The 14,572 ignored files
  were dependencies/generated hooks; no ignored application secret or user
  data files were identified. Dependency/hook contents were not individually
  audited.

## Limits and recommendation

Binary assets received raw signature scans, not OCR, audio transcription,
exhaustive metadata inspection or decoding of embedded/encoded content. No
archive, database-dump or private-key-container filenames were identified in
reachable history. Unfetched or unreachable Git objects are outside the scope
of a reachable-history review.

There is no confirmed credential-related blocker to sharing based on this
review. Publish only if exposing the contact/profile information and internal
deployment details is acceptable. Removing a value from the latest tree alone
does not remove its historical copies.

The audit changed no source, configuration, credentials or permissions.
This report was subsequently added at the user's explicit request; no
remediation or history rewriting was authorized.
