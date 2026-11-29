# Project Desk

A local Windows desktop workspace for managing projects with Codex: one global coordinator, project supervisors, parallel workers, and independent reviewers.

The application interface is currently in Russian. Project files, conversations, decisions, and reports are stored locally.

## Features

- A global coordinator chat spanning multiple projects, with access to individual supervisor and worker chats.
- A daily desk with selectable task suggestions, pending decisions, and accepted results across projects. Windows notifications link back to the relevant view.
- Kanban tasks, subtasks, dependencies, priorities, and resource-aware scheduling across projects.
- A unified inbox for questions, plan approvals, permissions, and important visual decisions.
- Five review roles: code, integration testing, UX/UI, requirements, and domain expertise. Supervisors assign corrections and request rechecks before accepting results.
- Project files, notes, skills, MCP connections, Markdown chat, and local Codex conversation import.
- Bundled GitHub Spec Kit scaffolding for specification-driven code work.
- Independent model, reasoning and speed settings for the global coordinator and project supervisors. Worker models can be selected by role or task.
- Result cards, connection diagnostics and source-verified project briefs.
- Full backups retain pending Git worktrees. Clean accepted worktrees can be backed up and removed from the app.
- Codex quota windows and an optional stop at 10% remaining quota. Resuming work requires an explicit user action.
- SQLite transactions for tasks, chat, questions and orchestration events, with portable JSON projections and migration of existing projects.
- Isolated Git worktrees for code tasks, staging review, conflict detection and controlled acceptance into project working files.
- A separate per-user background process, tray controls, optional Windows login startup, and read-only session reconciliation after interruptions.
- Project priorities, a shared executor budget, local backups, recovery checkpoints, and reversible project closure.

## Requirements

- Windows 10/11 x64.
- Node.js 22.13 or newer and npm for development.
- Git for Windows for isolated code worktrees.
- An installed Codex CLI and an authenticated account for AI features. Select the executable in application settings if automatic detection does not find it.
- Optional project-specific MCP servers and tools, such as Unity or Blender. Their availability and permissions are managed separately.

## Run from source

```powershell
npm.cmd ci
npm.cmd start
```

`Start.cmd` also starts the app and clears the Electron environment flag that can otherwise make Electron run as Node.

## Build

```powershell
npm.cmd run pack
npm.cmd run installer
```

The Windows app is written to `dist/v<version>/ProjectDesk-win32-x64/`. The per-user installer and SHA-256 checksum are written to `dist/installers/v<version>/`. Packaging uses an explicit runtime allowlist; local profiles, diagnostics, chats, development reports, and build scratch directories are excluded.

## Tests

```powershell
npm.cmd test
npm.cmd run test:portfolio
npm.cmd run test:pipeline
npm.cmd run test:reviews
npm.cmd run test:isolation
npm.cmd run test:service
npm.cmd run test:public
```

UI tests create isolated profiles and projects under `.work/`. Scripted agent fixtures use a deterministic scheduling budget; they do not run local ML or game-engine workloads. Integration checks execute a small real Node test suite against the fixture project.

`npm.cmd run test:reviews-real` is optional: it uses an authenticated Codex account and consumes its normal quota. It runs independent reviewers against a temporary sample project and retains the application's real resource checks.

## Local data and privacy

Application state is stored in `%APPDATA%/project-desk`. Each project has its own directory, with project metadata, files, notes, chats, checkpoints, and orchestration state. Back up both locations as appropriate.

Importing Codex history reads local conversation data and creates local copies. That history is separate from this repository. MCP credentials remain in their configured environment or authentication provider; connection forms store environment-variable names instead of token values.

An AI session sends the context needed for its task to the configured Codex service and may call connected tools. This is not an offline inference application. Only connect tools you trust with the data and permissions they receive.

Before publishing changes, run `npm.cmd run audit:public -- --staged`. The check rejects common credential formats, private profile files, personal Windows home paths, and local migration reports in staged content. Review the staged diff as well; automated checks are not exhaustive.

See [Runtime and recovery](docs/runtime.md) for migration, worktree acceptance, and service behavior.

## Heavy local workloads

For workflows involving local ML, Blender, or Unity, use a shared serial gate. Configure its path in the environment before launching Project Desk:

```powershell
$env:PROJECT_DESK_ASSET_GATE = 'C:/Tools/AssetPipeline/serial_gate.py'
npm.cmd start
```

The gate is an external, user-managed component. The app does not ship a machine-specific installation. The `game_asset_pipeline` MCP can provide the same workload lock when available. Agents must poll an existing job through timeouts and must not acquire the same lock twice. External manual launches are outside the app's scheduling control.

## Current limits

Project Desk is designed for one user on one Windows PC. The per-user background process continues while its UI is closed, as long as Windows is running and awake. Windows login startup is optional; it restores state without automatically resuming interrupted work. The Settings page checks official GitHub releases and prepares an update after verifying downloads and backups. Installation and rollback require a user action. Quota information can be delayed. The shared agent budget counts executors; supervisors use the same machine and still depend on available physical resources. Reviewers need the appropriate tools and access to run checks; unavailable checks are reported as blocked.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

A license for Project Desk itself has not been selected. Bundled third-party components retain their own licenses.
