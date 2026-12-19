# English voice acceptance (experimental)

This tool synthesizes English test phrases through the authenticated Athena
XTTS route, then uses a new, headed Edge context with fake microphone input and
the normal Frost Talk and typed controls. It does not modify runtime routing.
Select an approved test environment and use an isolated test account. The
account is logged in for the run and logged out and checked afterward.

Set `ATHENA_VOICE_TEST_ORIGIN`, `ATHENA_VOICE_TEST_USER`, and
`ATHENA_VOICE_TEST_PASSWORD` in private process configuration. An optional
`ATHENA_VOICE_TEST_CODE` supplies a second factor. For case 13 or `--all`, set
`ATHENA_VOICE_KEEPER_PHRASE` to the approved private test question. Never put
these values in shell history or committed files.

For a single safe greeting and its typed counterpart:

```
node scripts/voice-acceptance/run.cjs --case=1 --variant=clean
```

Use `--all` for the whole set, or `--case=N` to select a case. Variants are
`clean`, `wake`, `polite`, `filler`, `quiet`, and `silence`. Without
`--variant`, all six are run. `--all` can query real services, including
household and calendar data; run it only against an approved test environment.
For a bounded post-deploy run use `--all --budget-minutes=120`. This is a soft
budget checked between operations, not a hard wall-clock timeout: the current
operation and logout must finish. A budget-expired report is incomplete.

Audio and the JSON report contain private conversation data. They are saved
under a newly created `.tmp/voice-acceptance-*` directory; restrict access using
the host's filesystem permissions. No credential or cookie is saved there.
The report includes only actual exposed telemetry; `null` means unverified.
Client timing values are relative to the transcript milestone, and a negative
acknowledgement value means playback started before it. Realtime response
text/audio frames are not mistaken for first model token or audio playback.
An observed generic request path is not a verified agent route.

**Not an acceptance gate yet:** speaker identities, actual route, cap status,
data correctness, and forced-failure fallback are not verified. The runner
always exits nonzero, even after producing a report. A timeout or missing
telemetry is not a pass. Capturing the full requested measurements requires
additional reliable runtime evidence and real end-to-end validation.
