# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Report vulnerabilities privately using GitHub Security Advisories:
- **https://github.com/ijele-don/stellar-mcp/security/advisories/new**

When reporting, please include:
- A description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof of concept
- Affected files, tools, or configuration options

## Security Boundaries

`stellar-mcp` is designed with the following safety defaults:

- **Read-only Mainnet default:** `submit_transaction` is blocked on `mainnet` (and any custom network using the public network passphrase) unless `ALLOW_MAINNET_WRITES=true` is explicitly set.
- **Unsigned transaction building:** `build_transaction` does not require a private key and returns unsigned XDR for simulation or external wallet signing.
- **Automatic XDR risk auditing:** `XdrInspector` (`src/services/inspector.ts`) flags high- and medium-risk operations such as `ACCOUNT_MERGE`, `SIGNER_CHANGE`, `CLAWBACK`, `THRESHOLD_CHANGE`, `REVOKE_SPONSORSHIP`, and `EXCESSIVE_FEE`.
- **Log redaction:** `src/logger.ts` writes only to `stderr` and redacts `STELLAR_SECRET_KEY`, `secret`, `secretKey`, and `privateKey`.
