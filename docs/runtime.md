# Runtime and recovery in 2.6

## Background process

The installed executable starts a UI process and a separate per-user Electron background process. Closing the UI leaves work running. The tray menu can reopen the UI or stop the background process. This is not a Windows SCM service: it runs in the signed-in user's session, with access to that user's configured tools.

The **Служба и проекты** page provides explicit start/stop controls and optional startup at Windows login. Startup restores projects, queues, questions and checkpoints. Interrupted work remains paused; restoring quota never resumes it automatically. Sleep pauses Windows execution. After resume, active sessions are checked against Codex before their results are reconciled.

The UI uses a local named pipe with a random per-profile authentication secret. Disconnected mutation requests are not automatically replayed: an unknown result requires inspecting state before retrying. Do not share the profile directory or its service secret.

## Storage and migration

Each project stores its transactional database at `.history/state.sqlite`, using SQLite WAL and full synchronous commits. It contains tasks, conversation messages, requests, checkpoints and orchestration records, with indexed decisions and events. Existing JSON records are imported without deleting or rewriting their initial files. JSON remains a portable projection and supports detected external edits.

Database commits precede JSON export. A durable pending-export flag repairs a projection interrupted by a crash. Related changes in a synchronous Store transaction commit together. Files, user documents and Git repositories remain filesystem artifacts; SQLite cannot make an external tool or file operation part of the same transaction.

Application backups include synchronized JSON data and exclude SQLite transient files and worktree directories. Restoring a portable backup clears worktree pointers and pauses its queue, so the restored project cannot use the original project's worktrees. Keep the entire project directory if unaccepted worker proposals must also be retained. Do not downgrade and edit an active project with an older version while the new background process is running.

Recovery checks use read-only Codex thread metadata and completed turns. Complete assistant answers replace corresponding partial messages, using stable IDs to prevent duplicates. Recovery never invents task completion from text or reruns external actions. An unreachable remote session is shown as unverified; a still-running remote turn must finish or be explicitly handled before starting another one.

## Isolated code work

Code directions with approved plans use private Git repositories and real Git worktrees under `.history/workspaces`. Each worker starts from the direction's staging branch. `execution.writePaths` declares files it may change; `readPaths` adds source and dependency manifests needed by its isolated environment. Specify narrow paths: a baseline is limited to 512 MiB and 10,000 files. Generated dependencies, Unity caches and project metadata are excluded.

Workers submit commits to staging. Independent reviewers read that staging result; important visual decisions still require the user's response. Supervisor acceptance transfers reviewed changes to the project's working files only if their original hashes still match the baseline. Deletes require a separate user decision. Conflicts preserve both proposals and leave the original working files untouched; they require resolution before acceptance.

Project Desk does not switch, stage or commit the user's existing repository branch. The accepted result is applied to its working files. Worktrees isolate the code workflow; they do not sandbox a fully authorized shell or an external MCP server. Tool permissions and the serial asset-workload lock still apply. A source directory outside the registered project is not automatically included.

## Scheduling

Project priorities range from 1 (low) to 4 (urgent). A bounded wait-time boost reduces starvation. The shared executor cap is configurable from 1 to 16; project caps, dependency checks, file scopes, memory reserves and CPU/GPU checks also apply. Running work is not killed when the cap is lowered. The global coordinator can adjust the budget and priorities through `portfolio_schedule` according to user instructions, without resuming paused work.
