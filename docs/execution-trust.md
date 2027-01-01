# Execution evidence and its limits

ProjectDesk runner receipts bind a successful completed job to its recipe,
copied input manifest, environment fingerprint, persisted log and output manifest.
Receipt reuse rechecks those bindings. Edited or missing logs and changed, added
or removed output files invalidate the receipt. A model's statement that tests
passed is not a runner receipt.

The environment fingerprint includes platform, architecture, OS release,
environment-variable values through a hash, and the directly invoked command and
Codex executable identities. It does **not** enumerate every transitive module,
runtime dependency, dynamically loaded library, network response or executable
that a wrapper might subsequently invoke. A direct executable match must not be
presented as proof of that larger dependency closure.

The recipe's `evidenceClosedInputs` flag records an author's declaration only.
Runner evidence therefore reports incomplete dependency coverage regardless of
that flag. It cannot enter the complete-evidence reuse index. This also applies
when reading historical signed receipts with a complete flag: their observed
execution bindings remain verifiable, but the completeness claim is not carried
forward. Existing indexed bundles must be re-evaluated against this current
coverage and cannot be reused as complete proof. Independent reviewers may still
inspect a real execution and its explicit limits.

The local HMAC detects modifications by a party without the signing key. It is not
a publisher signature, independent attestation, or a defense against another
process with the same account's access to the key. Source and artifact SHA-256
checks establish byte identity, not author trust or program safety.

Execution retains configured Codex sandbox and approval settings. A permitted
workspace-write process is not a hermetic build: its read access, host tools and
network policy remain relevant. The serial gate coordinates participating local
workloads; it cannot control programs launched manually outside that gate.

The native updater verifies the selected installer pair, compatibility and
recovery checkpoints and rechecks mutable state before installation. It runs the
installer as the current user. This is not Hyper-V/ISO isolation or the historical
G1 research gate. Local packages must come from a trusted source; the update UI
explicitly distinguishes content hashes from publisher-signature verification.

The accepted P1 evaluator checks consistency of supplied preparation facts. Its
executionAllowed and liveReady values remain false. Neither its ready result nor
this document supplies execution authorization or independent review acceptance.

### Optional recipe checks (3.0.59)

Enable ZIP verification on a packaging recipe that outputs a directory. Place the completed ZIP and UTF-8 release-sha256.json next to one another. Use {"archive":"pack.zip","files":[{"path":"README.txt","sha256":"<64 lowercase hex characters>"}]}. Declare every file, including metadata, using exact case and slash separators. Keep the manifest outside the ZIP. A missing, extra or changed entry prevents publication. Each check covers a single nominated ZIP (512 MiB input, 2 GiB expanded, 12,000 entries). For a metadata-only correction, rerun just the packaging recipe or invoke node lib/archive-proof.cjs OUTPUT_DIRECTORY from the installed resources/app directory on Windows. The latter is a read-only check.

The optional tool check registers the executable and absolute local file paths passed as standalone arguments during owner activation. Use canonical paths, up to 24 files of up to 256 MiB each. Embedded flags, DLL discovery, directories, indirect scripts and downloaded responses are outside this evidence. Changing the command or its inputs requires a new activation. Active agent-enabled recipes expose a summary with no external paths. Stage verification does not imply full build reproducibility.

## Repeating a frozen data bundle

Copy the shipped lib/frozen-bundle.cjs verbatim into a clean recipe source directory as frozen-bundle.cjs. Use an isolated, offline, pinned $node test recipe with the single argument frozen-bundle.cjs and output folder out. Include only bundle-lock.json and payload/ alongside the script. The version 1 lock lists files as {path,kind,version,sha256}. Use paths rooted at payload/, and kind source, package or snapshot. Include each transitive package as frozen data. Use local files for every network snapshot. Payloads are limited to 512 files and 8 MiB total.

Set output to the independently expected SHA-256 of compact UTF-8 JSON {version:1,files:rows}, where rows are sorted by path and each row is [path,kind,version,sha256,base64]. See tests/frozen-bundle.test.cjs for an example. This recipe packages bytes only. No package scripts, runtime plugins or remote fetches are part of the algorithm.

Run twice in separate clean runner stages. Inspect the second receipt. Project Desk compares two signed records, distinct output locations, the expected data hash and exact emitted runtime inventory including hashes of loaded Windows modules at both observation points. Reproduction here describes those two recorded outputs only. It does not claim hermetic execution, continuously monitor DLL loads, or promote the receipt to full release evidence. Other recipe types retain their existing restrictions.
