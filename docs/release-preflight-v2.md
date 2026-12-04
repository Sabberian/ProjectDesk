# Release preflight preparation contract, revision 2

`lib/release-preflight.cjs` exports `evaluatePreflight(input)`. This is a pure
consistency evaluator, not a collector, launcher, approval or acceptance service.
Every result retains `executionAllowed: false` and `liveReady: false`.
Revision 1 is rejected rather than silently reinterpreted.

## Input boundary

Input has `schemaVersion: 2`, `mode: synthetic | measured`, an immutable nonempty
`identity`, and a `facts` dictionary. Each fact carries `state`, `kind`, `source`,
the same `identity`, and a typed `value`. A provenance string is a declaration;
this module cannot establish its truth or freshness without a trusted collector.

Only JSON trees are accepted. Cycles, shared object references, accessors,
non-enumerable data properties, sparse arrays and exotic prototypes are rejected.
The normal non-enumerable array `length` property is allowed. Frozen ordinary
objects remain valid. Validation permits at most 64 levels, 100,000 visited values
and 4,194,304 UTF-16 code units across keys and strings. These are input-processing
limits, not permission to increase project scope or resource budgets. Rejection
happens before receipt cloning, including for fields the evaluator does not use.

## Current observations

Required current facts retain their revision-1 meanings: storage roles and
physical-volume budgets; duration, timeout and progress budgets; relay identity
and readiness; scope limits; complete expected/actual source manifests and their
verification; executor and recipe registry; per-stage capability, authorization,
prerequisites and isolation; dependency order; and every preservation guard.

Their state must be `observed`. Kind is `current` in measured mode and `synthetic`
in fixture mode. Missing, unknown, historical, malformed or differently identified
required facts block the result. Authorization never supplies missing capability.

## Planned artifact contracts

`chain.inputPins`, `chain.outputPins`, and every
`chain.<source|build|test|delivery|install>.<inputPins|outputPins>` are plans.
They require `state: planned`, with kind `plan` in measured mode or `synthetic`
in fixture mode. Their receipt entries have `status: planned`.

Each value is a nonempty set of unique `{id, sha256}` entries. A SHA-256 constrains
expected content when it is already known. Explicit `null` means that future
content has not been produced or its hash is not yet known. Omitting the field or
the entire plan is invalid. No placeholder hash is fabricated for a novel build.
Complete IDs and hash constraints must agree at adjacent stage boundaries and at
the outer chain boundaries; plan continuity is not observed artifact existence.

## Actual stage results

Optional `artifact.<step>.outputPins` facts describe produced artifacts. If present,
they require current observed provenance, the attempt identity, nonempty unique
`{id, sha256}` entries with actual non-null SHA-256 values, and a paired current
boolean `artifact.<step>.verified` fact. That verification must be true. Unknown
or missing evidence in a claimed result blocks; historical evidence is rejected.

Observed IDs must exactly match the complete planned output set. Every known
planned hash must match. A null planned hash permits the newly observed content
hash without relabelling the earlier plan as a measurement. The collector remains
responsible for checking real bytes, containment, executor provenance and freshness.

When neither result fact is supplied, the receipt records `not-produced`. A plan
can therefore be internally ready before future outputs exist, while granting no
execution authority. Measured-mode result basis is `supplied-plan-and-measurements`;
fixture basis remains `synthetic`. Actual execution admission requires a separate
trusted integration gate and its independent acceptance.

## Reuse and acceptance

This revision addresses the three findings from the original independent code and
requirements reviews: hidden fields lost by JSON cloning, exponential shared-DAG
traversal, and planned pins presented as measurements. The original frozen audit
package remains unchanged. Existing pure cases are retained with the explicit
revision-2 plan states; new cases reproduce each finding and test absent future
outputs, actual-result mismatch and missing verification.

Passing these fixtures is preparation evidence only. A new immutable review
snapshot, independent code and requirements verdicts, trusted collection, guarded
runtime integration and real execution acceptance remain separate requirements.
