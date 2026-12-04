# 3.0.9 acceptance checkpoint

Delivered through ProjectDesk from 3.0.8. The restarted service confirmed 3.0.9;
all 4,016 expected packaged files matched, including Electron and dependencies.
Nine projects were preserved; the profile checkpoint reused all 1,397 files.
Actual update time was 2m38s on this machine. The accepted source was synchronized
through the application's codebase API.

## Changes and compatibility

- Incoming Codex frames are limited to 32 MiB before decoding/parsing, including
  incomplete lines without a newline. Overflow fails pending requests and stops
  the owned connection. No mutation is automatically replayed. Outgoing frames and
  queued writes have the same limit and are rejected before being sent.
- Structured history import reads metadata, turn pages and item pages, then writes
  the existing `thread.json` and `messages.json` formats incrementally. Raw tool
  records are retained. Fetch failures and repeated cursors publish nothing.
  Active conversations are deferred; timestamp changes during import reject the
  candidate snapshot. This is not a server-side transactional snapshot guarantee.
- Local JSONL history uses bounded lines and streamed message projection. Original
  journal bytes are retained. Embedded image data stays in the raw journal instead
  of being duplicated into display text. A line exceeding 32 MiB produces an error;
  the source journal is not edited or silently truncated.
- Each completed archive file is replaced atomically, raw data first; the index
  updates afterward. This is not an atomic transaction spanning all archive files.
  Existing archive data and the original Codex history remain separate.
- The data contract remains compatible: an actual packaged 3.0.8 archive reader
  successfully read the new imported message projection.

The pagination contract follows the official app-server schemas:
[turn pages](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/schema/json/v2/ThreadTurnsListParams.json)
and [item pages](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/schema/json/v2/ThreadItemsListParams.json).
The methods were also exercised against the installed Codex runtime, using a
completed ProjectDesk reviewer conversation and a disposable destination.

## Verification

- 263 regression tests passed, including frame overflow without replay, split
  Unicode, archive cursor/fetch failures, changed conversations and raw image
  preservation.
- Native import retained 6 messages and 36 raw items; the previous packaged reader
  returned the same messages. Native runner output/log binding passed again.
- Fifty sequential worker lifecycle rounds passed in 174 seconds; all 50 worker
  processes exited. The main consent-bearing session remained. Service RSS was
  120.8 MiB initially and 140.4 MiB at the final sample; final heap was 14.2 MiB.
  This fixture does not establish an overnight or whole-system memory guarantee.
- A 28.5 MB / 20,000-message local import compared the former accumulate-all
  strategy with streaming in separate sequential Node processes. Sampled maximum
  RSS was 210 versus 63 MiB; heap was 141 versus 8 MiB. Elapsed time was effectively
  unchanged (1,312 versus 1,298 ms). These are fixture measurements.

Packaged archive UI passed. An isolated native application-only update from 3.0.9 to a fixture 3.0.10 and rollback passed, preserving a late task change. Full-mode native update coverage is retained from 3.0.8; updater code is unchanged. Actual delivery was independently verified as recorded above.

## Remaining completion work

1. Reconcile native release preflight with the actual updater/build mechanisms.
   Preserve existing hash, space, sandbox, permission, recovery and rollback checks;
   collect missing current facts before expensive side effects. Keep unknown facts
   explicit and recheck mutable facts at execution. The accepted pure P1 evaluator
   remains a consistency check, never an execution permit.
2. State the runner trust boundary precisely. HMAC/source/direct-executable checks
   do not establish publisher authenticity, every transitive dependency or safety
   against a local actor holding the signing key. Do not label those unknowns PASS.
3. Finish attachment UX against the original criteria: visible preview/removal
   before sending and correct delivery to the addressed agent. Existing import,
   clipboard paste, persistent draft links and spacing must be reused.
4. Record an actual development cycle separately from microbenchmarks, distinguishing
   model work, queue waits, review, build/test and installation. Do not infer model
   token or cycle savings from file IO timings.

Historical Hyper-V/ISO/G1 research remains unpassed and separate from the working
native updater. These notes do not silently close its old formal requirements.
