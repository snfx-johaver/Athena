# English voice acceptance (experimental)

This tool synthesizes English test phrases through the authenticated Athena
XTTS route, then uses a new, headed Edge context with fake microphone input and
the normal Frost Talk and typed controls. It does not modify runtime routing.
Select an approved test environment and use an isolated test account. The
account is logged in for the run and logged out and checked afterward.
Set `ATHENA_VOICE_BROWSER_EXECUTABLE` to an absolute executable path to use a
trusted Chromium-compatible browser instead of Edge.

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
Both voice and typed modes run by default; `--mode=voice` or `--mode=typed`
selects just one for a targeted diagnostic and is not full parity coverage.
The fake microphone plays each clip once, followed by six seconds of silence
to allow the configured end-of-speech detector to finish without replaying it.
The voice browser context retains its fake device stream until cleanup and
hands the app cloned streams. Chromium otherwise restarts the WAV whenever
the app releases and reacquires the microphone, even with `%noloop`. This
fixture does not test physical microphone release or reacquisition.
The isolated browser initially denies microphone access so Frost cannot consume
the clip during load-time wake-word arming. After Frost reports that it stayed
unarmed, the harness grants microphone permission and presses Talk. If that
startup confirmation is unavailable, the run stops rather than assuming the
clip was preserved.
For a bounded post-deploy run use `--all --budget-minutes=120`. This is a soft
budget checked between operations, not a hard wall-clock timeout: the current
operation and logout must finish. A budget-expired report is incomplete.
SIGINT and SIGTERM request a graceful stop: the current browser or API
operation may finish first, then the harness attempts and verifies logout and
writes its report. Forced termination, a process crash, or loss of the host
cannot guarantee cleanup. A report's `logoutStatus` is `confirmed` only after
both logout and the subsequent authentication check succeed; `unconfirmed`
requires independent session reconciliation.

Audio and the JSON report contain private conversation data. They are saved
under a newly created `.tmp/voice-acceptance-*` directory; restrict access using
the host's filesystem permissions. No credential or cookie is saved there.
The private report can include correlated opaque turn, native-run and task IDs;
do not include them when publishing redacted results.
The report includes only actual exposed telemetry; `null` means unverified.
When a browser step fails, its case row retains available partial evidence,
`pass` and `terminal` remain null, and `browserStep` identifies the operation
without recording selector or error text. Failed response-body reads are
counted as `bodyReadFailures`, not treated as evidence. Cleanup failures are
listed separately so they do not erase the original failure. Relevant failed
requests are counted as `evidenceRequestFailures`. Request and response-body
collection is bounded; `evidenceIncomplete` indicates it did not settle in
time. Either failure or incomplete collection prevents attribution.
Client timing values are relative to the transcript milestone, and a negative
acknowledgement value means playback started before it. Realtime response
text/audio frames are not mistaken for first model token or audio playback.
Voice timing and acknowledgement measurements require a uniquely matched
native task and the same client turn ID; a model-token event must also match
the native run ID. Multiple transcript completions are ambiguous. Missing
correlation leaves these measurements unverified, including on realtime paths.
`observedTranscriptCompletionCount` counts recognized realtime completion
frames and successful voice transcription responses containing text, including
empty text; `observedNonemptyTranscriptCount` counts only nonblank transcripts.
`transcriptEvidenceStatus` is `missing`, `unique`, or `ambiguous` according to
the nonempty count; `incomplete` marks interrupted or recorded failed evidence
collection, and typed turns use `not_applicable`. These are observations, not
proof that all completions were captured. Voice attribution also requires the
unique nonempty batch transcription request's turn ID to match the task's turn
ID; a realtime completion without that binding remains uncorrelated. Source or
frame parsing can prevent observation without a recorded
failure, and no status identifies why voice input was missed.
Attribution is checked again after browser-context cleanup; an ambiguous or
changed transcript or task leaves route, terminal, answer text and correlated
timings unverified rather than attaching earlier evidence to a later result.
The browser's own task-recovery reads can supply `taskResultText` only when a
terminal snapshot matches the unique task and native run. `taskResultStatus`
reports unavailable, invalid, conflicting or mismatched evidence rather than
guessing. This is the task's stored result, not proof it was displayed or
spoken; `finalText` remains null because unrelated assistant messages cannot
be safely attributed from their order in the page. A terminal status also
requires the matching snapshot and request-path completion to agree.
`requestPathTotalMs`, when present, is the client wall-clock interval from
request-path creation to terminal update for that task. It is not a typed
first-token or audible-playback measurement. Paths without task IDs, repeated
terminal updates, direct-chat turns and missing snapshots remain unverified.
An observed generic request path is not a verified agent route. For a uniquely
matched native task, the harness also reads its authenticated event records:
run-correlated template receipts identify the local route, and a correlated
foreground-cap receipt identifies a cap hit. A native first-text-delta
measurement is reported separately from first-token latency because its
baseline is native dispatch, not transcript arrival.
When available, turn-correlated answer-text, TTS-enqueue, TTS-request and
acknowledgement-end timestamps use the transcript baseline. The first TTS
request also reports browser-observed request-to-headers and request-to-body-end
durations, provided exactly one first-chunk request matches. Those durations
include network and server work; they do not separate queueing from synthesis.

**Not an acceptance gate yet:** speaker identities, native model routes, cap
status without a matching receipt, data correctness, and forced-failure
fallback are not verified. The runner
always exits nonzero, even after producing a report. A timeout or missing
telemetry is not a pass. Capturing the full requested measurements requires
additional reliable runtime evidence and real end-to-end validation.

On Windows, `node tests/voice-acceptance-browser.cjs --windows-offline-stt`
also synthesizes speech locally and transcribes the browser-recorded WAV with
Windows dictation. The fixture blocks non-local browser traffic and uses
synthetic task and transcription endpoints. It does not exercise Athena's
server transcription route, its configured speech provider, or deployment.
