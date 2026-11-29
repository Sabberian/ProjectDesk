# Delivery criteria: 2.7–2.9

## 2.7
- Result cards aggregate tasks, review findings, evidence, artifacts and pending user decisions.
- Conflicts can be inspected and assigned to an isolated resolver; resolution requires fresh independent review.
- Connection checks distinguish configured MCP servers from live tool availability; reconnect never resumes work. Export excludes secrets and conversation text.
- Full backups retain unaccepted worktrees and restore them into independent directories with repaired Git metadata.

## 2.8
- Project briefs and handoffs have explicit sources, content hashes, verification and stale status.
- Supervisors and workers can read bounded context packs and search decisions, summaries and artifacts.
- Manual notes remain protected; generated summaries are visibly unverified until checked against sources.

## 2.9
- GitHub releases can be checked and downloaded from the fixed official repository, with SHA-256 verification.
- Update application is an explicit action, requires an idle service and verified profile/project backups, and uses a helper outside the installation directory.
- A cached installer and checkpoint allow rollback without silently overwriting post-update user work.
- Worktree cleanup has a preview, stale-preview checks and a verified full backup before removing only completed clean workspaces.
- Test with isolated profiles, build/install the final release, preserve real project data and manual quota pauses.
