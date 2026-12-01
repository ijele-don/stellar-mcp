# stellar-mcp

A lightweight, **zero-CLI-dependency** Model Context Protocol (MCP) server for **Stellar & Soroban debugging, diagnostics, and safe contract workflows**.

Built on `@stellar/stellar-sdk` and `@modelcontextprotocol/sdk`, `stellar-mcp` gives AI coding assistants (Claude Code, Cursor, Claude Desktop, Windsurf) direct, structured access to Soroban contract specs, transaction simulation diagnostics, XDR decoding, storage & TTL health, and safe transaction building.

## Key Features

- **Zero external CLI dependency:** Parses Soroban WASM `contractspecv0` sections, XDR structures, and RPC/Horizon calls directly in Node.js via `@stellar/stellar-sdk`.
- **Soroban Debugging & Diagnostics:**
  - `simulate_transaction`: Decodes return values, CPU/memory cost, resource fees, read/write footprints, diagnostic events, restore preambles, and host errors.
  - `diagnose_soroban_error`: Translates `Error(Contract, #N)`, `Error(Storage, MissingValue)`, `Error(Auth, InvalidAction)`, `Error(Budget, ExceededLimit)`, and VM traps into root-cause explanations and fixes (and resolves `#[contracterror]` enum names when `contract_id` is supplied).
  - `analyze_contract_storage`: Inspects instance and keyed storage entries, calculates remaining TTL in ledgers and days, and flags oversized or expiring/archived entries.
- **Safe-by-Default Guardrails:**
  - **Mainnet is read-only & simulate-only by default.** `submit_transaction` blocks `mainnet` unless `ALLOW_MAINNET_WRITES=true` is explicitly configured.
  - `build_transaction` returns **unsigned XDR** with an automatic `XdrInspector` security report.
  - `inspect_xdr` flags high-risk operations (account merges, signer/threshold changes, clawbacks, excessive fees) before signing.
- **MCP Resources & Prompts:** Exposes live network/contract/account resources and guided debugging/audit prompts.

---

## Quick Start

### Claude Code

```bash
claude mcp add stellar-mcp -- npx -y stellar-mcp
```

Or for local development from source:

```bash
npm install && npm run build
claude mcp add stellar-mcp -- node /absolute/path/to/stellar-mcp/dist/index.js
```

### Cursor / Windsurf / Claude Desktop

Add to your MCP configuration (`~/.cursor/mcp.json`, `~/.codeium/windsurf/mcp_config.json`, or `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "stellar-mcp": {
      "command": "npx",
      "args": ["-y", "stellar-mcp"],
      "env": {
        "STELLAR_NETWORK": "testnet",
        "ALLOW_MAINNET_WRITES": "false"
      }
    }
  }
}
```

---

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `STELLAR_NETWORK` | `testnet` | `mainnet`, `testnet`, `futurenet`, `local`, or `custom` |
| `HORIZON_URL` | preset | Custom Horizon URL (required if `custom` without `SOROBAN_RPC_URL`) |
| `SOROBAN_RPC_URL` | preset | Custom Soroban RPC URL |
| `NETWORK_PASSPHRASE` | preset | Custom network passphrase |
| `ALLOW_MAINNET_WRITES` | `false` | Must be `true` to allow `submit_transaction` on `mainnet` |
| `STELLAR_SECRET_KEY` | unset | Optional `S...` key for in-process signing when `sign: true` |
| `LOG_LEVEL` | `info` | `error`, `warn`, `info`, or `debug` (writes strictly to `stderr`) |

---

## Tools (12)

| Tool | Purpose |
| --- | --- |
| `get_network_status` | Soroban RPC health, latest ledger, protocol version, and write policy |
| `get_account` | Account balances (XLM & issued assets), sequence, thresholds, signers |
| `get_transaction` | Fetch tx by hash (Soroban RPC + Horizon fallback) with decoded envelope & events |
| `fetch_contract_spec` | Decode `contractspecv0` ABI (functions, structs, enums, unions, error codes) |
| `simulate_transaction` | Simulate tx XDR with full cost, footprint, events, restore & error diagnosis |
| `diagnose_soroban_error` | Decode Soroban host/contract error strings into explanations & fixes |
| `inspect_xdr` | Security/safety audit of a `TransactionEnvelope` XDR |
| `decode_xdr` | Decode `TransactionEnvelope`, `ScVal`, `LedgerKey`, `LedgerEntryData`, `DiagnosticEvent`, or `SorobanTransactionData` |
| `analyze_contract_storage` | Inspect contract storage byte sizes, TTL ledgers/days, and rent recommendations |
| `get_contract_events` | Query and decode recent contract events |
| `build_transaction` | Build unsigned XDR (`payment`, `change_trust`, `invoke_contract`) + safety report |
| `submit_transaction` | Submit XDR (mainnet blocked by default unless `ALLOW_MAINNET_WRITES=true`) |

## Resources & Prompts

**Resources & Templates:**
- `stellar://network/status`
- `soroban://contract/{contract_id}/spec`
- `stellar://account/{account_id}`

**Prompts:**
- `debug-failed-tx`
- `audit-contract-storage`
- `review-xdr-safety`

---

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

### Live Testnet Verification & CI

Unit tests (`npm test`) run offline with no network dependency and are executed automatically in GitHub Actions CI (`.github/workflows/ci.yml`) on Node 20 and 22.

To run the live Stellar Testnet integration suite against `https://soroban-testnet.stellar.org`:

```bash
npm run test:testnet
```

## License & Attribution

MIT License — see [LICENSE](./LICENSE).

Originally inspired by [pulsar](https://github.com/benelabs/pulsar) (MIT, Copyright (c) 2026 pulsar community), rebuilt with a clean zero-CLI-dependency core, Soroban diagnostics, MCP resources/prompts, and mainnet safety defaults.
