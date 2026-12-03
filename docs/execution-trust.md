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
