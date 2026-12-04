# Contributing to `stellar-mcp`

Thank you for considering contributing to `stellar-mcp`! This guide covers local setup, testing, adding tools, safety rules, and pull request conventions.

## Prerequisites

- **Node.js `>= 20.0.0`** (CI tests against Node 20 and Node 22)
- `npm` (uses `package-lock.json`)

## Local Setup

```bash
git clone https://github.com/ijele-don/stellar-mcp.git
cd stellar-mcp
npm install
cp .env.example .env
```

Verify your environment before making changes:

```bash
npm run typecheck
npm run build
npm test
```

## Testing

- **Offline unit tests (`npm test`):** Run via Vitest (`tests/*.test.ts`). All unit tests must remain deterministic and completely network-free.
- **Live Testnet integration tests (`npm run test:testnet`):** Runs `tests/testnet.integration.test.ts` with `RUN_TESTNET_TESTS=true` against Stellar Testnet. Use this when changing RPC, Horizon, or WASM spec behavior.

## Adding a New MCP Tool

1. Create a new module in `src/tools/<tool_name>.ts` exporting:
   - A Zod input schema (`<ToolName>InputSchema`)
   - An async handler function
2. Register the tool in [`src/registry.ts`](./src/registry.ts) by adding an entry to `TOOL_REGISTRY` with both `zodSchema` and the JSON `inputSchema`.
3. Add unit tests in `tests/` covering input validation, expected outputs, and error cases.
4. Update [`README.md`](./README.md) (Tools Reference) to document the new tool, its required/optional inputs, and return fields.

## Safety & Hygiene Rules

- **Never log to `stdout`:** In `stdio` transport mode, `stdout` carries MCP JSON-RPC frames. Always use [`src/logger.ts`](./src/logger.ts) (which writes to `stderr` and redacts sensitive fields).
- **Preserve mainnet safety defaults:** Mainnet is read-only and simulate-only by default (`ALLOW_MAINNET_WRITES=false`). Any write or submission path must respect `assertWriteAllowed` in [`src/services/networks.ts`](./src/services/networks.ts).
- **Never commit secrets:** Do not commit `.env` files, `STELLAR_SECRET_KEY` values, or private keys.

## Pull Request & Commit Conventions

1. Branch from `main` and keep pull requests focused on a single change.
2. Follow [Conventional Commits](https://www.conventionalcommits.org/) for commit messages (e.g., `feat(tools): ...`, `fix(xdr): ...`, `docs: ...`, `test: ...`).
3. Ensure `npm run typecheck`, `npm run build`, and `npm test` all pass before opening or updating a PR.
