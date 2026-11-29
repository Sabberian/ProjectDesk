# Contributing

Use Node.js 22+ on Windows. Install locked dependencies with `npm ci`.

1. Keep application state and sample projects outside tracked source files. `.work/` is the default location for development output.
2. Add focused checks for data integrity and behavioral changes. Run `npm test` and the affected UI scenario.
3. Use fake accounts and deterministic fixtures in automated tests. Real Codex tests are opt-in and consume account quota.
4. Preserve project IDs, chat history, approval boundaries, resource limits, and manual resume behavior.
5. Before committing, review `git diff --cached` and run `npm run audit:public -- --staged`. Do not add credentials, personal conversation exports, screenshots of real projects, or user profiles.

Build the app with `npm run pack`; create a Windows installer with `npm run installer`. Production packaging is restricted to runtime files and dependencies.
