# CLAUDE.md

Project instructions for Claude Code working in `google-forms-mcp`:

- Language: TypeScript (strict mode, Node.js 20+, ESM `NodeNext`).
- Never use raw Google token passthrough in production OAuth mode; keep the MCP OAuth 2.1 Resource Server separation in `src/auth.ts`.
- Never log access tokens, refresh tokens, client secrets, or form respondent PII.
- Always call `setPublishSettings` when creating forms with `publish: true` (required by Google Forms API v1 for forms created after June 30, 2026).
- Keep all MCP tool schemas documented with `.describe(...)` and proper MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`).
- Run `npm run build` and tests after every code change.
