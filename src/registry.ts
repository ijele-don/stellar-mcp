import { z } from 'zod';

import {
  analyzeContractStorage,
  AnalyzeContractStorageInputSchema,
} from './tools/analyze_contract_storage.js';
import {
  buildTransaction,
  BuildTransactionInputSchema,
} from './tools/build_transaction.js';
import {
  callContract,
  CallContractInputSchema,
} from './tools/call_contract.js';
import { decodeXdr, DecodeXdrInputSchema } from './tools/decode_xdr.js';
import {
  diagnoseSorobanError,
  DiagnoseSorobanErrorInputSchema,
} from './tools/diagnose_soroban_error.js';
import {
  fetchContractSpec,
  FetchContractSpecInputSchema,
} from './tools/fetch_contract_spec.js';
import { getAccount, GetAccountInputSchema } from './tools/get_account.js';
import {
  getContractEvents,
  GetContractEventsInputSchema,
} from './tools/get_contract_events.js';
import {
  getNetworkStatus,
  GetNetworkStatusInputSchema,
} from './tools/get_network_status.js';
import {
  getTransaction,
  GetTransactionInputSchema,
} from './tools/get_transaction.js';
import { inspectXdr, InspectXdrInputSchema } from './tools/inspect_xdr.js';
import { NETWORK_JSON_PROPERTY } from './tools/schemas.js';
import {
  simulateTransaction,
  SimulateTransactionInputSchema,
} from './tools/simulate_transaction.js';
import {
  submitTransaction,
  SubmitTransactionInputSchema,
} from './tools/submit_transaction.js';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  zodSchema: z.ZodTypeAny;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (args: any) => Promise<unknown>;
}

export const TOOL_REGISTRY: ToolDefinition[] = [
  {
    name: 'get_network_status',
    description:
      'Check Soroban RPC health, latest ledger sequence, protocol version, endpoints, and mainnet write-policy status.',
    zodSchema: GetNetworkStatusInputSchema,
    handler: getNetworkStatus,
    inputSchema: {
      type: 'object',
      properties: {
        network: NETWORK_JSON_PROPERTY,
      },
    },
  },
  {
    name: 'get_account',
    description:
      'Fetch Stellar account balances (XLM & issued assets), sequence number, thresholds, and signers.',
    zodSchema: GetAccountInputSchema,
    handler: getAccount,
    inputSchema: {
      type: 'object',
      properties: {
        account_id: {
          type: 'string',
          description: 'Stellar account public key (G...)',
        },
        asset_code: {
          type: 'string',
          description: 'Optional asset code filter (e.g. USDC, XLM)',
        },
        asset_issuer: {
          type: 'string',
          description: 'Optional asset issuer public key (G...)',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['account_id'],
    },
  },
  {
    name: 'get_transaction',
    description:
      'Fetch a transaction by 64-char hex hash via Soroban RPC (with Horizon fallback) and decode its envelope, return value, and events.',
    zodSchema: GetTransactionInputSchema,
    handler: getTransaction,
    inputSchema: {
      type: 'object',
      properties: {
        tx_hash: {
          type: 'string',
          description: '64-character hex transaction hash',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['tx_hash'],
    },
  },
  {
    name: 'fetch_contract_spec',
    description:
      'Fetch and decode the ABI/spec (functions, structs, enums, unions, #[contracterror] codes) directly from a deployed Soroban contract WASM.',
    zodSchema: FetchContractSpecInputSchema,
    handler: fetchContractSpec,
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: {
          type: 'string',
          description: 'Soroban contract ID (C...)',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['contract_id'],
    },
  },
  {
    name: 'call_contract',
    description:
      'Execute a read-only Soroban contract call via simulation. Automatically validates method and arguments against the deployed contractspecv0 ABI and decodes the return value, cost, events, and errors without requiring a funded account.',
    zodSchema: CallContractInputSchema,
    handler: callContract,
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: {
          type: 'string',
          description: 'Soroban contract ID (C...)',
        },
        method: {
          type: 'string',
          description: 'Contract function name to invoke',
        },
        args: {
          type: 'array',
          description:
            'Arguments as plain JSON values (auto-typed via contractspecv0 ABI) or { value, type } objects',
          items: {},
        },
        source_account: {
          type: 'string',
          description:
            'Optional G... source account for simulation (defaults to an ephemeral read-only account)',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['contract_id', 'method'],
    },
  },
  {
    name: 'simulate_transaction',
    description:
      'Simulate a base64 TransactionEnvelope XDR on Soroban RPC. Returns decoded return value, CPU/memory cost, min resource fee, decoded ledger footprint, events, restore preamble, or structured error diagnosis.',
    zodSchema: SimulateTransactionInputSchema,
    handler: simulateTransaction,
    inputSchema: {
      type: 'object',
      properties: {
        xdr: {
          type: 'string',
          description: 'Base64-encoded TransactionEnvelope XDR',
        },
        contract_id: {
          type: 'string',
          description:
            'Optional contract ID (C...) to resolve custom #[contracterror] codes on failure',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['xdr'],
    },
  },
  {
    name: 'diagnose_soroban_error',
    description:
      'Decode a Soroban host error string (e.g. "HostError: Error(Contract, #4)" or "Error(Storage, MissingValue)") into root cause, explanation, and suggested fix. Optionally resolves custom contract error names.',
    zodSchema: DiagnoseSorobanErrorInputSchema,
    handler: diagnoseSorobanError,
    inputSchema: {
      type: 'object',
      properties: {
        error_message: {
          type: 'string',
          description: 'Raw Soroban error string',
        },
        contract_id: {
          type: 'string',
          description: 'Optional contract ID (C...) to look up #[contracterror] enum names',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['error_message'],
    },
  },
  {
    name: 'inspect_xdr',
    description:
      'Decode a TransactionEnvelope XDR and run a security/safety audit (detecting account merges, signer/threshold changes, clawbacks, excessive fees, and Soroban host invocations).',
    zodSchema: InspectXdrInputSchema,
    handler: inspectXdr,
    inputSchema: {
      type: 'object',
      properties: {
        xdr: {
          type: 'string',
          description: 'Base64-encoded TransactionEnvelope XDR',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['xdr'],
    },
  },
  {
    name: 'decode_xdr',
    description:
      'Decode base64-encoded Stellar XDR (TransactionEnvelope, TransactionResult, TransactionMeta, SorobanAuthorizationEntry, ScVal, LedgerKey, LedgerEntryData, DiagnosticEvent, or SorobanTransactionData) into readable JSON.',
    zodSchema: DecodeXdrInputSchema,
    handler: decodeXdr,
    inputSchema: {
      type: 'object',
      properties: {
        xdr: {
          type: 'string',
          description: 'Base64-encoded XDR string',
        },
        type: {
          type: 'string',
          enum: [
            'TransactionEnvelope',
            'TransactionResult',
            'TransactionMeta',
            'SorobanAuthorizationEntry',
            'ScVal',
            'LedgerKey',
            'LedgerEntryData',
            'DiagnosticEvent',
            'SorobanTransactionData',
          ],
          description: 'XDR type to decode',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['xdr', 'type'],
    },
  },
  {
    name: 'analyze_contract_storage',
    description:
      'Inspect a Soroban contract instance storage (and optional extra LedgerKey XDRs), compute remaining TTL in ledgers/days, and flag oversized or expiring/archived entries.',
    zodSchema: AnalyzeContractStorageInputSchema,
    handler: analyzeContractStorage,
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: {
          type: 'string',
          description: 'Soroban contract ID (C...)',
        },
        additional_keys: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional base64 LedgerKey XDRs (max 50)',
        },
        storage_keys: {
          type: 'array',
          description:
            'Optional structured storage keys to inspect without crafting raw XDR (max 50)',
          items: {
            type: 'object',
            properties: {
              key: { description: 'Key value (symbol, string, address, or number)' },
              key_type: {
                type: 'string',
                description:
                  'Optional ScVal type hint (symbol, string, address, u32, i128, vec, Vec<T>, map, Map<K,V>, struct, enum, option, Option<T>, timepoint, duration)',
              },
              durability: {
                type: 'string',
                enum: ['persistent', 'temporary'],
                default: 'persistent',
              },
            },
            required: ['key'],
          },
        },
        size_threshold_bytes: {
          type: 'number',
          default: 1024,
          description: 'Flag entries larger than this byte size (default 1024)',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['contract_id'],
    },
  },
  {
    name: 'call_contract',
    description:
      'Execute a read-only Soroban contract call via simulation. Automatically validates method and arguments against the deployed contractspecv0 ABI and decodes the return value, cost, events, and errors without requiring a funded account.',
    zodSchema: CallContractInputSchema,
    handler: callContract,
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: {
          type: 'string',
          description: 'Soroban contract ID (C...)',
        },
        method: {
          type: 'string',
          description: 'Contract function name to invoke',
        },
        args: {
          type: 'array',
          description:
            'Arguments as plain JSON values (auto-typed via contractspecv0 ABI) or { value, type } objects',
          items: {},
        },
        source_account: {
          type: 'string',
          description:
            'Optional G... source account for simulation (defaults to an ephemeral read-only account)',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['contract_id', 'method'],
    },
  },
  {
    name: 'get_contract_events',
    description:
      'Query recent Soroban contract events for a contract ID and decode their topics and values.',
    zodSchema: GetContractEventsInputSchema,
    handler: getContractEvents,
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: {
          type: 'string',
          description: 'Soroban contract ID (C...)',
        },
        start_ledger: {
          type: 'number',
          description:
            'Starting ledger sequence (defaults to max(oldestLedger, latestLedger - 1000))',
        },
        end_ledger: {
          type: 'number',
          description: 'Optional exclusive ending ledger sequence',
        },
        cursor: {
          type: 'string',
          description: 'Pagination cursor from a previous get_contract_events response',
        },
        event_type: {
          type: 'string',
          enum: ['contract', 'system'],
          default: 'contract',
          description: 'Event type filter (default: contract)',
        },
        topics: {
          type: 'array',
          items: {
            type: 'array',
            items: {},
          },
          description:
            'Optional topic filters: each segment can be "*", "**", base64 ScVal XDR, "type:value" shorthand (e.g. "symbol:transfer", "address:G..."), or { value, type }',
        },
        limit: {
          type: 'number',
          default: 20,
          description: 'Max events to return (1-100, default 20)',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['contract_id'],
    },
  },
  {
    name: 'call_contract',
    description:
      'Execute a read-only Soroban contract call via simulation. Automatically validates method and arguments against the deployed contractspecv0 ABI and decodes the return value, cost, events, and errors without requiring a funded account.',
    zodSchema: CallContractInputSchema,
    handler: callContract,
    inputSchema: {
      type: 'object',
      properties: {
        contract_id: {
          type: 'string',
          description: 'Soroban contract ID (C...)',
        },
        method: {
          type: 'string',
          description: 'Contract function name to invoke',
        },
        args: {
          type: 'array',
          description:
            'Arguments as plain JSON values (auto-typed via contractspecv0 ABI) or { value, type } objects',
          items: {},
        },
        source_account: {
          type: 'string',
          description:
            'Optional G... source account for simulation (defaults to an ephemeral read-only account)',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['contract_id', 'method'],
    },
  },
  {
    name: 'build_transaction',
    description:
      'Build an unsigned Stellar/Soroban TransactionEnvelope XDR (payment, change_trust, invoke_contract, restore_footprint, or extend_footprint_ttl) with automatic sequence lookup, optional Soroban auto_prepare, and safety inspection.',
    zodSchema: BuildTransactionInputSchema,
    handler: buildTransaction,
    inputSchema: {
      type: 'object',
      properties: {
        source_account: {
          type: 'string',
          description: 'Source account public key (G...)',
        },
        operations: {
          type: 'array',
          description:
            'Array of operations (payment, change_trust, invoke_contract, restore_footprint, extend_footprint_ttl)',
          items: {
            oneOf: [
              {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['payment'] },
                  destination: { type: 'string', description: 'Destination account (G...)' },
                  amount: { type: 'string', description: 'Amount string (up to 7 decimals)' },
                  asset_code: { type: 'string', default: 'XLM' },
                  asset_issuer: { type: 'string', description: 'Issuer (G...) for non-XLM assets' },
                },
                required: ['type', 'destination', 'amount'],
              },
              {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['change_trust'] },
                  asset_code: { type: 'string' },
                  asset_issuer: { type: 'string' },
                  limit: { type: 'string' },
                },
                required: ['type', 'asset_code', 'asset_issuer'],
              },
              {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['invoke_contract'] },
                  contract_id: { type: 'string', description: 'Contract ID (C...)' },
                  method: { type: 'string', description: 'Contract function name' },
                  args: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        value: {},
                        type: {
                          type: 'string',
                          description:
                            'Optional ScVal type hint (address, symbol, string, bool, void, u32, i32, u64, i64, u128, i128, u256, i256, timepoint, duration, bytes, bytesN, vec, Vec<T>, map, Map<K,V>, struct, enum, option, Option<T>)',
                        },
                      },
                      required: ['value'],
                    },
                  },
                },
                required: ['type', 'contract_id', 'method'],
              },
              {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['restore_footprint'] },
                  soroban_data_xdr: {
                    type: 'string',
                    description: 'Optional base64 SorobanTransactionData XDR',
                  },
                  ledger_keys: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Optional base64 LedgerKey XDRs to restore',
                  },
                },
                required: ['type'],
              },
              {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['extend_footprint_ttl'] },
                  extend_to: { type: 'number', description: 'Ledgers to extend TTL to' },
                  ledger_keys: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Base64 LedgerKey XDRs to extend',
                  },
                },
                required: ['type', 'extend_to', 'ledger_keys'],
              },
            ],
          },
        },
        memo: {
          type: 'string',
          description: 'Optional text memo (max 28 bytes)',
        },
        fee_stroops: {
          type: 'string',
          description: 'Optional fee in stroops (defaults to BASE_FEE)',
        },
        timeout_seconds: {
          type: 'number',
          default: 300,
          description: 'Transaction timeout in seconds (default 300)',
        },
        auto_prepare: {
          type: 'boolean',
          default: false,
          description:
            'Simulate and assemble Soroban footprint, resource limits, and auth entries automatically',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['source_account', 'operations'],
    },
  },
  {
    name: 'submit_transaction',
    description:
      'Submit a transaction XDR to Soroban RPC (with Horizon fallback). Mainnet writes are BLOCKED by default unless ALLOW_MAINNET_WRITES=true.',
    zodSchema: SubmitTransactionInputSchema,
    handler: submitTransaction,
    inputSchema: {
      type: 'object',
      properties: {
        xdr: {
          type: 'string',
          description: 'Base64-encoded TransactionEnvelope XDR',
        },
        sign: {
          type: 'boolean',
          default: false,
          description:
            'Sign in-process using STELLAR_SECRET_KEY before submitting (non-mainnet only by default)',
        },
        auto_prepare: {
          type: 'boolean',
          default: false,
          description:
            'Simulate and assemble Soroban resources/auth before signing and submitting',
        },
        wait_for_result: {
          type: 'boolean',
          default: true,
          description: 'Poll until confirmed or timed out (default true)',
        },
        wait_timeout_ms: {
          type: 'number',
          default: 20000,
          description: 'Polling timeout in ms (1000-60000)',
        },
        network: NETWORK_JSON_PROPERTY,
      },
      required: ['xdr'],
    },
  },
];

export const TOOL_MAP = new Map<string, ToolDefinition>(
  TOOL_REGISTRY.map((t) => [t.name, t])
);
