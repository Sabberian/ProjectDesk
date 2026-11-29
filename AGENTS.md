# Repository instructions

- Product runtime: `main.cjs`, `engine.cjs`, `desktop.cjs`, `ipc-methods.cjs`, `mcp.cjs`, `preload.cjs`, `lib/`, `ui/`, and `assets/`.
- Install dependencies with `npm ci`; run `npm test` and relevant UI scenarios before submitting behavioral changes.
- Never use a real user profile for automated tests. Use `.work/` and deterministic fixtures.
- Do not commit conversation exports, credentials, private diagnostics, local paths, or project profiles. Run `npm run audit:public -- --staged` before publishing.
- Preserve permission checks, manual resume after quota stops, project recovery, and file-boundary protections.
- Run local ML, Blender, and Unity workloads sequentially through a configured shared serial gate or the asset-pipeline MCP. Do not run such workloads as part of ordinary CI. Do not bypass an occupied lock or start another job after a client timeout.
