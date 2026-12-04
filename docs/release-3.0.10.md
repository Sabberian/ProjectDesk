# Attachment completion checkpoint

This candidate reuses existing file import, clipboard paste and draft links.
Both the supervisor and addressed worker composers show removable attachment
cards. Removing a card removes only its message reference; the original project
file remains available to other messages and history. Deferred imports retain
the originating draft even if the user switches projects or worker tabs.

PNG, JPEG and WebP preview eligibility is checked from a bounded header read
before Chromium decodes the original image. Large or unsupported images retain
a file card. At most eight cards are rendered. No image bytes are cached in
application draft state. This is a practical resource bound for ordinary files,
not an adversarial decoder sandbox or an atomic file snapshot guarantee.

Message attachment paths resolve in the original project rather than a worker's
potentially older worktree. Only files explicitly linked by that message are
included. Images become native localImage inputs; other files get explicit
absolute read references. Existing sandbox and approval settings are unchanged.
Supervisor notifications summarize worker attachments instead of duplicating
their image inputs into another agent's context.

Validation: 265 regression tests passed; the three attachment tests passed again
after correcting the legacy PNG fixture. Source task-status/shared-project UI
checks passed, including real image decoding, draft retention and non-destructive
removal. Source and packaged team scenarios passed: a queued image reaches only
its addressed worker, while the supervisor pause and unrelated queues remain.
Screenshots were inspected at normal and compact widths. No real model was used
by these deterministic UI scenarios.

Installer delivery is a separate checkpoint. Native preflight integration and
measured AI-cycle acceptance remain follow-on work. The current executor trust
scope is documented in [execution-trust.md](execution-trust.md).

Actual delivery passed: upgraded through ProjectDesk from 3.0.9; all 4,017 expected
files matched, nine projects were preserved, and accepted source was synchronized
through the codebase API. Installation took 144.534 seconds on this machine.
