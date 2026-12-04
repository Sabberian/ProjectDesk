# Native delivery resource checks

The native prebuilt-installer route now checks shared-volume peak allocations
before copying a local installer pair. It accounts for staging and final cache
files simultaneously and repeats the remaining-space check before each copy.
Already verified cache files are revalidated and reused without duplicate copies.
The candidate retains the observed storage budget and its explicit scope.

When both packaged distributions are available, the export includes their expanded
file sizes. The application accounts for a full declared payload at the install
destination and simultaneously in TEMP. Update preparation combines these with
profile/project allocations by physical volume. Immediately before launching the
installer it measures available space again. Rollback uses the paired former
payload size. The observed gate result is persisted with the update job.

Older packages and recovery jobs without this declaration retain their existing
recovery behavior and are explicitly marked legacy-unknown for expanded footprint
coverage; the UI explains the missing estimate. They are never upgraded to a
declared-payload result by guessing a compression ratio. Declared sizes do not
prove that an untrusted installer will obey them or constrain arbitrary script IO.

Online downloads check destination space before requesting installer bytes.
Release metadata is limited to 1 MiB and checksum text to 16 KiB while streaming,
before conversion to text or JSON. Oversized responses cancel their reader rather
than allocating the whole body and checking the length afterward.

These are enforced native IO checks, using the existing volume-budget guard.
They are not fabricated source/build/test facts for the accepted pure P1 graph.
Existing installer hashes, paired rollback, project/profile checks, native helper
handshake and execution-time verification remain in force. This checkpoint does
not establish publisher authenticity,
VM isolation, or the old ISO/G1 requirements. A free-space observation is not a
reservation against other programs using the disk.

Agent instructions also request smaller tool responses and artifact-backed logs.
The actual historical review baseline and its limits are documented in
[development-cycle-baseline.md](development-cycle-baseline.md). No reduction in
AI tokens or model execution time is claimed without a comparable later run.

All 270 regression tests passed. Packaged native application-only and full-checkpoint
update/rollback scenarios passed, including edits made after update. All four
installed fixture jobs retained declared-payload coverage and observed volume
checks. Screenshots were inspected. The fixture successor version is synthetic;
actual delivery of this release remains a separate installation checkpoint.

Actual delivery: updated through ProjectDesk from 3.0.10, restarted service version
confirmed, all 4,020 expected distribution files matched, and nine projects were
preserved. The application-only update took 150.513 seconds on this machine.
The 3.0.10 service performed this upgrade; the new admission logic was exercised
in the isolated 3.0.11 fixtures and is available for subsequent updates. The
installed payload includes that logic, independently verified against the package.
