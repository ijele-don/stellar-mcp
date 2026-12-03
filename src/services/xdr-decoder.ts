import {
  Address,
  FeeBumpTransaction,
  StrKey,
  Transaction,
  TransactionBuilder,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

import { type NetworkName } from '../config.js';
import { XdrDecodeError } from '../errors.js';
import { toJsonSafe } from '../utils/json.js';
import { XdrInspector, type InspectionReport } from './inspector.js';
import { resolveNetworkConfig } from './networks.js';

export function decodeScVal(input: xdr.ScVal | string): unknown {
  const scVal =
    typeof input === 'string' ? xdr.ScVal.fromXDR(input, 'base64') : input;

  try {
    return toJsonSafe(scValToNative(scVal));
  } catch {
    return {
      scval_type: scVal.type,
      raw_xdr: scVal.toXDR('base64'),
    };
  }
}

export interface DecodedLedgerKey {
  type: string;
  contract_id?: string;
  account_id?: string;
  durability?: string;
  key?: unknown;
  wasm_hash?: string;
  raw_xdr: string;
}

export function decodeLedgerKey(input: xdr.LedgerKey | string): DecodedLedgerKey {
  let lk: xdr.LedgerKey;
  let rawXdr: string;
  try {
    if (typeof input === 'string') {
      rawXdr = input;
      lk = xdr.LedgerKey.fromXDR(input, 'base64');
    } else {
      lk = input;
      rawXdr = lk.toXDR('base64');
    }
  } catch (err) {
    throw new XdrDecodeError(
      `Failed to decode LedgerKey XDR: ${(err as Error).message}`
    );
  }

  const kind = lk.type;
  const result: DecodedLedgerKey = { type: kind, raw_xdr: rawXdr };

  switch (lk.type) {
    case 'contractData': {
      const cd = lk.contractData;
      result.contract_id = formatScAddress(cd.contract);
      result.durability = cd.durability.name;
      result.key = decodeScVal(cd.key);
      break;
    }
    case 'contractCode': {
      result.wasm_hash = Buffer.from(lk.contractCode.hash.value).toString('hex');
      break;
    }
    case 'account': {
      if (lk.account.accountId.type === 'publicKeyTypeEd25519') {
        result.account_id = StrKey.encodeEd25519PublicKey(
          lk.account.accountId.ed25519.value
        );
      }
      break;
    }
    case 'trustline': {
      if (lk.trustLine.accountId.type === 'publicKeyTypeEd25519') {
        result.account_id = StrKey.encodeEd25519PublicKey(
          lk.trustLine.accountId.ed25519.value
        );
      }
      break;
    }
    default:
      break;
  }

  return result;
}

export function decodeLedgerEntryData(xdrBase64: string): unknown {
  try {
    const entry = xdr.LedgerEntryData.fromXDR(xdrBase64, 'base64');
    if (entry.type === 'contractData') {
      const cd = entry.contractData;
      return {
        type: entry.type,
        contract_id: formatScAddress(cd.contract),
        durability: cd.durability.name,
        key: decodeScVal(cd.key),
        val: decodeScVal(cd.val),
      };
    }

    if (entry.type === 'contractCode') {
      const cc = entry.contractCode;
      return {
        type: entry.type,
        wasm_hash: Buffer.from(cc.hash.value).toString('hex'),
        code_bytes: cc.code.length,
      };
    }

    return {
      type: entry.type,
      raw_xdr: xdrBase64,
    };
  } catch (err) {
    throw new XdrDecodeError(
      `Failed to decode LedgerEntryData XDR: ${(err as Error).message}`
    );
  }
}

export interface DecodedEvent {
  type: string;
  contract_id?: string;
  topics: unknown[];
  data: unknown;
  in_successful_contract_call?: boolean;
}

export function decodeDiagnosticEvents(
  events: Array<xdr.DiagnosticEvent | string>
): DecodedEvent[] {
  return events.map((ev) => {
    try {
      const diag =
        typeof ev === 'string' ? xdr.DiagnosticEvent.fromXDR(ev, 'base64') : ev;
      const event = diag.event;
      const body = event.body.v0;
      const contractIdBytes = event.contractId;

      return {
        type: event.type.name,
        ...(contractIdBytes
          ? { contract_id: StrKey.encodeContract(Buffer.from(contractIdBytes.value)) }
          : {}),
        topics: body.topics.map((t) => decodeScVal(t)),
        data: decodeScVal(body.data),
        in_successful_contract_call: diag.inSuccessfulContractCall,
      };
    } catch {
      return {
        type: 'unknown',
        topics: [],
        data: typeof ev === 'string' ? ev : ev.toXDR('base64'),
      };
    }
  });
}

export interface DecodedTransactionSummary {
  is_fee_bump: boolean;
  source_account: string;
  fee_stroops: string;
  sequence?: string;
  memo?: unknown;
  time_bounds?: { minTime: string; maxTime: string };
  signature_count: number;
  operations: Array<{ index: number; type: string; details: unknown }>;
  inspection: InspectionReport;
}

export function decodeTransactionEnvelope(
  xdrBase64: string,
  network?: NetworkName
): DecodedTransactionSummary {
  const { networkPassphrase } = resolveNetworkConfig(network);
  let parsed: Transaction | FeeBumpTransaction;

  try {
    parsed = TransactionBuilder.fromXDR(xdrBase64, networkPassphrase);
  } catch (err) {
    throw new XdrDecodeError(
      `Failed to decode TransactionEnvelope XDR: ${(err as Error).message}`
    );
  }

  const isFeeBump = parsed instanceof FeeBumpTransaction;
  const inner = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;

  const operations = inner.operations.map((op, index) => ({
    index,
    type: op.type,
    details: toJsonSafe(op),
  }));

  return {
    is_fee_bump: isFeeBump,
    source_account: parsed instanceof FeeBumpTransaction ? parsed.feeSource : inner.source,
    fee_stroops: parsed.fee,
    sequence: inner.sequence,
    ...(inner.memo && inner.memo.type !== 'none'
      ? { memo: { type: inner.memo.type, value: toJsonSafe(inner.memo.value) } }
      : {}),
    ...(inner.timeBounds ? { time_bounds: inner.timeBounds } : {}),
    signature_count: parsed.signatures.length,
    operations,
    inspection: new XdrInspector(parsed).inspect(),
  };
}

export interface SorobanErrorDiagnosis {
  raw: string;
  category: string;
  code: string;
  contract_error_code?: number;
  explanation: string;
  suggested_fix: string;
}

const KNOWN_ERROR_GUIDES: Record<
  string,
  { explanation: string; suggested_fix: string }
> = {
  'Storage:MissingValue': {
    explanation:
      'The contract attempted to read a ledger storage key that does not exist or has expired/been archived.',
    suggested_fix:
      'Verify the contract is initialized, check the storage key & durability tier (instance/persistent/temporary), or simulate to see if ledger entry restoration is needed.',
  },
  'Storage:ExceededLimit': {
    explanation: 'The contract storage read/write exceeded Soroban ledger entry size or count limits.',
    suggested_fix:
      'Split large maps/vectors into separate persistent keys rather than storing them in a single instance or map entry.',
  },
  'Auth:InvalidAction': {
    explanation:
      'Authorization check (`require_auth`) failed or an unexpected invocation was present in the auth tree.',
    suggested_fix:
      'Ensure the transaction includes valid Soroban authorization entries for all required addresses and sub-invocations, and simulate before signing.',
  },
  'Auth:InvalidInput': {
    explanation: 'Malformed or mismatched authorization payload provided to the Soroban host.',
    suggested_fix:
      'Re-run simulateTransaction to regenerate fresh SorobanAuthorizationEntry payloads and re-sign.',
  },
  'Budget:ExceededLimit': {
    explanation:
      'Transaction execution exceeded the Soroban CPU instruction or memory byte budget.',
    suggested_fix:
      'Optimize loops/allocations in the contract, reduce storage deserialization size, or split batch operations across multiple transactions.',
  },
  'WasmVm:InvalidAction': {
    explanation:
      'The contract WASM VM trapped (e.g., unreachable, panic!, integer overflow, or unwrap() on None/Err).',
    suggested_fix:
      'Inspect the contract panic/assert conditions and diagnostic events from simulateTransaction to locate the failing assertion.',
  },
  'Context:InvalidAction': {
    explanation: 'Invalid host context action (e.g., calling an invalid cross-contract target or unsupported host operation).',
    suggested_fix:
      'Verify the target contract ID exists on the selected network and the invoked function name & argument types match the contract spec.',
  },
  'Value:InvalidInput': {
    explanation: 'An ScVal argument or return value has an unexpected type or invalid encoding.',
    suggested_fix:
      'Check the contract spec via fetch_contract_spec and verify each argument ScVal type (e.g., u32 vs i128 vs Symbol vs Address).',
  },
};

export function decodeSorobanError(errorMessage: string): SorobanErrorDiagnosis {
  const hostMatch = errorMessage.match(/Error\(\s*([A-Za-z0-9_]+)\s*,\s*([^)]+)\s*\)/);

  if (!hostMatch) {
    return {
      raw: errorMessage,
      category: 'Unknown',
      code: 'UnparsedError',
      explanation: 'Could not match a standard Soroban HostError(Category, Code) pattern.',
      suggested_fix:
        'Check full RPC response, diagnostic events, and transaction XDR using simulate_transaction or inspect_xdr.',
    };
  }

  const category = hostMatch[1].trim();
  const code = hostMatch[2].trim();

  if (category === 'Contract' && /^#\d+$/.test(code)) {
    const contractCode = Number.parseInt(code.slice(1), 10);
    return {
      raw: errorMessage,
      category,
      code,
      contract_error_code: contractCode,
      explanation: `Contract returned custom #[contracterror] code #${contractCode}.`,
      suggested_fix:
        'Look up error code #' +
        contractCode +
        ' in the contract spec (use diagnose_soroban_error with contract_id or fetch_contract_spec).',
    };
  }

  const guide = KNOWN_ERROR_GUIDES[`${category}:${code}`];
  if (guide) {
    return {
      raw: errorMessage,
      category,
      code,
      ...guide,
    };
  }

  return {
    raw: errorMessage,
    category,
    code,
    explanation: `Soroban host raised ${category} error: ${code}.`,
    suggested_fix:
      'Inspect diagnostic events from simulate_transaction and verify contract arguments, auth entries, and ledger state.',
  };
}

function formatScAddress(addr: xdr.ScAddress): string {
  try {
    return Address.fromScAddress(addr).toString();
  } catch {
    return addr.type;
  }
}
