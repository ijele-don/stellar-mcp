import {
  Address,
  FeeBumpTransaction,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

import { type NetworkName } from '../config.js';
import { ValidationError, XdrDecodeError } from '../errors.js';
import { toJsonSafe } from '../utils/json.js';
import { type ContractSpecResult } from './contract-spec.js';
import { XdrInspector, type InspectionReport } from './inspector.js';
import { resolveNetworkConfig } from './networks.js';

export function decodeScVal(input: xdr.ScVal | string): unknown {
  let scVal: xdr.ScVal;
  if (typeof input === 'string') {
    try {
      scVal = xdr.ScVal.fromXDR(input, 'base64');
    } catch (err) {
      throw new XdrDecodeError(
        `Failed to decode ScVal XDR: ${(err as Error).message}`
      );
    }
  } else {
    scVal = input;
  }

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

    if (entry.type === 'account') {
      const acc = entry.account;
      const accountId =
        acc.accountId.type === 'publicKeyTypeEd25519'
          ? StrKey.encodeEd25519PublicKey(acc.accountId.ed25519.value)
          : acc.accountId.type;
      return {
        type: entry.type,
        account_id: accountId,
        balance_stroops: acc.balance.toString(),
        seq_num: acc.seqNum.toString(),
        num_sub_entries: acc.numSubEntries,
        flags: acc.flags,
        thresholds: Buffer.from(acc.thresholds.value).toString('hex'),
      };
    }

    if (entry.type === 'trustline') {
      const tl = entry.trustLine;
      const accountId =
        tl.accountId.type === 'publicKeyTypeEd25519'
          ? StrKey.encodeEd25519PublicKey(tl.accountId.ed25519.value)
          : tl.accountId.type;
      return {
        type: entry.type,
        account_id: accountId,
        asset: toJsonSafe(tl.asset.toJson()),
        balance: tl.balance.toString(),
        limit: tl.limit.toString(),
        flags: tl.flags,
      };
    }

    if (entry.type === 'ttl') {
      const ttl = entry.ttl;
      return {
        type: entry.type,
        key_hash: Buffer.from(ttl.keyHash.value).toString('hex'),
        live_until_ledger_seq: ttl.liveUntilLedgerSeq,
      };
    }

    if (entry.type === 'offer') {
      const offer = entry.offer;
      const sellerId =
        offer.sellerId.type === 'publicKeyTypeEd25519'
          ? StrKey.encodeEd25519PublicKey(offer.sellerId.ed25519.value)
          : offer.sellerId.type;
      return {
        type: entry.type,
        seller_id: sellerId,
        offer_id: offer.offerId.toString(),
        amount: offer.amount.toString(),
        price: { n: offer.price.n, d: offer.price.d },
      };
    }

    if (entry.type === 'claimableBalance') {
      const cb = entry.claimableBalance;
      return {
        type: entry.type,
        balance_id: toJsonSafe(cb.balanceId.toJson()),
        asset: toJsonSafe(cb.asset.toJson()),
        amount: cb.amount.toString(),
      };
    }

    return {
      type: entry.type,
      decoded: toJsonSafe(entry.toJson()),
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
  // Storage
  'Storage:MissingValue': {
    explanation:
      'The contract attempted to read a ledger storage key that does not exist or has expired/been archived.',
    suggested_fix:
      'Verify the contract is initialized, check the storage key & durability tier (instance/persistent/temporary), or simulate to see if ledger entry restoration is needed.',
  },
  'Storage:ExistingValue': {
    explanation:
      'The contract attempted to create or initialize a storage entry that already exists.',
    suggested_fix:
      'Check whether the contract or key is already initialized; avoid re-initializing existing state.',
  },
  'Storage:ExceededLimit': {
    explanation:
      'The contract storage read/write exceeded Soroban ledger entry size or count limits.',
    suggested_fix:
      'Split large maps/vectors into separate persistent keys rather than storing them in a single instance or map entry.',
  },
  'Storage:InvalidInput': {
    explanation:
      'An invalid storage key, durability tier, or ledger entry payload was passed to a storage host function.',
    suggested_fix:
      'Verify the storage key ScVal encoding and durability tier (instance, persistent, temporary).',
  },
  'Storage:InvalidAction': {
    explanation:
      'The requested storage operation is not permitted in the current contract execution state.',
    suggested_fix:
      'Ensure the contract is not attempting a disallowed write during a read-only or invalid context.',
  },

  // Auth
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
  'Auth:MissingValue': {
    explanation:
      'A required SorobanAuthorizationEntry or signature credential was missing for `require_auth` / `require_auth_for_args`.',
    suggested_fix:
      'Simulate the transaction with auto_prepare=true to populate all required auth entries and sign each one.',
  },
  'Auth:ExceededLimit': {
    explanation:
      'Authorization tree depth, entry count, or signature verification exceeded Soroban host limits.',
    suggested_fix:
      'Reduce nested cross-contract auth depth or split multi-signer operations across transactions.',
  },

  // Budget
  'Budget:ExceededLimit': {
    explanation:
      'Transaction execution exceeded the Soroban CPU instruction or memory byte budget.',
    suggested_fix:
      'Optimize loops/allocations in the contract, reduce storage deserialization size, or split batch operations across multiple transactions.',
  },
  'Budget:InternalError': {
    explanation: 'Internal metering failure in the Soroban host budget tracker.',
    suggested_fix:
      'Retry simulation against a healthy RPC node or inspect transaction footprint and resource limits.',
  },

  // WasmVm
  'WasmVm:InvalidAction': {
    explanation:
      'The contract WASM VM trapped (e.g., unreachable, panic!, integer overflow, or unwrap() on None/Err).',
    suggested_fix:
      'Inspect the contract panic/assert conditions and diagnostic events from simulateTransaction to locate the failing assertion.',
  },
  'WasmVm:ArithDomain': {
    explanation:
      'Arithmetic domain error inside the contract WASM VM (e.g., division by zero or checked/overflowing integer arithmetic).',
    suggested_fix:
      'Check divisors, subtraction underflows, and checked_* math in the failing contract function.',
  },
  'WasmVm:IndexBounds': {
    explanation:
      'Out-of-bounds memory, table, or vector/slice index access inside the contract WASM VM.',
    suggested_fix:
      'Verify array/vector lengths and indices before indexing in the contract.',
  },
  'WasmVm:InvalidInput': {
    explanation: 'Invalid argument or host-call input passed by or to the contract WASM module.',
    suggested_fix:
      'Check function argument types against fetch_contract_spec and inspect diagnostic events.',
  },
  'WasmVm:UnexpectedType': {
    explanation: 'WASM VM encountered an unexpected value type during host-to-guest conversion.',
    suggested_fix:
      'Verify the deployed WASM ABI matches the caller arguments via fetch_contract_spec.',
  },
  'WasmVm:UnexpectedSize': {
    explanation: 'WASM VM encountered an unexpected byte or buffer length.',
    suggested_fix:
      'Check fixed-length byte arrays (e.g. BytesN<32>) and linear memory bounds.',
  },
  'WasmVm:ExceededLimit': {
    explanation: 'Contract WASM execution exceeded VM stack, memory pages, or call depth limits.',
    suggested_fix:
      'Reduce recursion depth, stack allocations, or linear memory growth in the contract.',
  },
  'WasmVm:InternalError': {
    explanation: 'Internal WASM VM execution error in the Soroban host.',
    suggested_fix:
      'Recompile with the target soroban-sdk version and re-simulate on RPC.',
  },

  // Context
  'Context:InvalidAction': {
    explanation:
      'Invalid host context action (e.g., calling an invalid cross-contract target or unsupported host operation).',
    suggested_fix:
      'Verify the target contract ID exists on the selected network and the invoked function name & argument types match the contract spec.',
  },
  'Context:InvalidInput': {
    explanation: 'Invalid argument passed to a Soroban host context operation (e.g., event topics or contract address).',
    suggested_fix:
      'Check contract addresses, function symbols, and event topic/data encoding.',
  },
  'Context:MissingValue': {
    explanation: 'Referenced contract instance, WASM hash, or context resource does not exist on the ledger.',
    suggested_fix:
      'Confirm the contract is deployed and not archived on the target network.',
  },
  'Context:ExceededLimit': {
    explanation: 'Host context exceeded allowed call depth, event size, or return data limits.',
    suggested_fix:
      'Reduce cross-contract call nesting or event payload sizes.',
  },

  // Value
  'Value:InvalidInput': {
    explanation: 'An ScVal argument or return value has an unexpected type or invalid encoding.',
    suggested_fix:
      'Check the contract spec via fetch_contract_spec and verify each argument ScVal type (e.g., u32 vs i128 vs Symbol vs Address).',
  },
  'Value:UnexpectedType': {
    explanation: 'An ScVal had a different variant type than the host or contract expected.',
    suggested_fix:
      'Compare argument types against fetch_contract_spec (e.g., Symbol vs String, u32 vs i128).',
  },
  'Value:UnexpectedSize': {
    explanation: 'An ScVal byte array, symbol, or vector had an unexpected length.',
    suggested_fix:
      'Verify BytesN<N> lengths (e.g. 32 bytes for hashes) and symbol/string lengths.',
  },
  'Value:ArithDomain': {
    explanation: 'Numeric ScVal conversion or arithmetic exceeded valid domain bounds (e.g. negative value for unsigned type).',
    suggested_fix:
      'Ensure numeric inputs fit within the target integer bit-width and signedness.',
  },
  'Value:IndexBounds': {
    explanation: 'Index out of bounds when accessing an ScVal vector or tuple.',
    suggested_fix:
      'Verify tuple/vector lengths match what the contract expects.',
  },

  // Object
  'Object:MissingValue': {
    explanation: 'Referenced host object handle (Vec, Map, Bytes, Address) was not found.',
    suggested_fix:
      'Ensure object handles or keys exist before reading from host objects.',
  },
  'Object:IndexBounds': {
    explanation: 'Out-of-bounds index access on a host Vec or Bytes object.',
    suggested_fix:
      'Check collection length before indexing in the contract.',
  },
  'Object:UnexpectedType': {
    explanation: 'Host object handle pointed to a different ScVal object type than expected.',
    suggested_fix:
      'Verify the contract ABI types for structs, maps, and vectors.',
  },
  'Object:UnexpectedSize': {
    explanation: 'Host object (e.g. BytesN or fixed array) size did not match expected length.',
    suggested_fix:
      'Check expected byte/element lengths in the contract spec.',
  },
  'Object:InvalidInput': {
    explanation: 'Invalid input supplied to a host object manipulation function.',
    suggested_fix:
      'Verify map key ordering, vector arguments, and ScVal types.',
  },

  // Crypto
  'Crypto:InvalidInput': {
    explanation: 'Cryptographic host function received malformed key, signature, or message bytes.',
    suggested_fix:
      'Verify ed25519/secp256k1 public key, signature, and hash byte lengths.',
  },
  'Crypto:InvalidAction': {
    explanation: 'Cryptographic verification failed (e.g. invalid ed25519 or secp256k1 signature).',
    suggested_fix:
      'Check the signing keypair, payload hash/preimage, and signature encoding.',
  },
  'Crypto:UnexpectedSize': {
    explanation: 'Cryptographic input had an unexpected byte length (e.g. 32-byte key or 64-byte signature).',
    suggested_fix:
      'Ensure keys, hashes, and signatures match exact expected byte sizes.',
  },

  // Events
  'Events:InvalidInput': {
    explanation: 'Invalid event topic or data ScVal emitted by the contract.',
    suggested_fix:
      'Ensure event topics are valid ScVals and within Soroban topic count limits.',
  },
  'Events:ExceededLimit': {
    explanation: 'Contract emitted too many events or exceeded event size limits.',
    suggested_fix:
      'Reduce per-invocation event count or payload sizes.',
  },
  'Events:InvalidAction': {
    explanation: 'Event emission is not permitted in the current execution context.',
    suggested_fix:
      'Check whether the contract is invoking event emission from an invalid context.',
  },
};

const CATEGORY_GUIDES: Record<string, string> = {
  Storage: 'Ledger storage read/write operation failed.',
  Auth: 'Soroban authorization (`require_auth`) verification failed.',
  Budget: 'Soroban CPU instruction or memory budget check failed.',
  WasmVm: 'Contract WASM virtual machine execution trapped.',
  Context: 'Soroban host execution context rejected the operation.',
  Value: 'ScVal value validation or conversion failed.',
  Object: 'Soroban host object (Vec/Map/Bytes) operation failed.',
  Crypto: 'Soroban cryptographic host function failed.',
  Events: 'Contract event emission failed.',
};

const CODE_GUIDES: Record<string, string> = {
  MissingValue: 'A required key, entry, or credential was missing or archived.',
  ExistingValue: 'An entry or key already exists.',
  ExceededLimit: 'A Soroban size, count, depth, or resource limit was exceeded.',
  InvalidInput: 'An input value or encoding was invalid.',
  InvalidAction: 'The requested action is not allowed in the current state.',
  InternalError: 'An internal host error occurred.',
  UnexpectedType: 'A value had an unexpected ScVal or host object type.',
  UnexpectedSize: 'A value or buffer had an unexpected byte/element length.',
  ArithDomain: 'An arithmetic overflow, underflow, or division by zero occurred.',
  IndexBounds: 'An index was out of bounds.',
};

const CLASSIC_RESULT_GUIDES: Record<
  string,
  { category: string; explanation: string; suggested_fix: string }
> = {
  tx_bad_seq: {
    category: 'Transaction',
    explanation: 'Transaction sequence number does not match the source account current sequence + 1.',
    suggested_fix: 'Fetch the latest account sequence via get_account or rebuild with build_transaction.',
  },
  tx_insufficient_fee: {
    category: 'Transaction',
    explanation: 'Transaction fee is below the network minimum or Soroban resource fee.',
    suggested_fix: 'Run simulate_transaction to get min_resource_fee_stroops or set auto_prepare=true.',
  },
  tx_bad_auth: {
    category: 'Transaction',
    explanation: 'Missing, invalid, or insufficient signatures for the transaction source account/thresholds.',
    suggested_fix: 'Verify the signing keypair, network passphrase, and account signer weights.',
  },
  tx_insufficient_balance: {
    category: 'Transaction',
    explanation: 'Source account has insufficient XLM balance to cover the fee and minimum reserve.',
    suggested_fix: 'Fund the account (or use Friendbot on testnet) and check reserves with get_account.',
  },
  tx_soroban_invalid: {
    category: 'Transaction',
    explanation: 'Soroban transaction data (footprint, resource limits, or refundable fee) is invalid.',
    suggested_fix: 'Re-run simulate_transaction and assemble the prepared XDR before signing.',
  },
  op_underfunded: {
    category: 'Operation',
    explanation: 'Source account does not have enough asset balance above its minimum reserve.',
    suggested_fix: 'Check balances and subentry reserves using get_account.',
  },
  op_no_trust: {
    category: 'Operation',
    explanation: 'Destination or source account lacks a trustline for the specified non-native asset.',
    suggested_fix: 'Submit a change_trust operation for the asset before transferring.',
  },
  op_not_authorized: {
    category: 'Operation',
    explanation: 'Account trustline is not authorized by the asset issuer (AUTH_REQUIRED).',
    suggested_fix: 'Request issuer authorization for the trustline.',
  },
  op_line_full: {
    category: 'Operation',
    explanation: 'Destination trustline limit would be exceeded by this payment.',
    suggested_fix: 'Increase the destination trustline limit via change_trust.',
  },
};

function normalizeErrorToken(token: string, prefixRegex: RegExp): string {
  return token.trim().replace(prefixRegex, '');
}

export function decodeSorobanError(errorMessage: string): SorobanErrorDiagnosis {
  const hostMatch = errorMessage.match(/Error\(\s*([A-Za-z0-9_]+)\s*,\s*([^)]+)\s*\)/);

  if (!hostMatch) {
    const lower = errorMessage.toLowerCase();
    for (const [classicCode, classicGuide] of Object.entries(CLASSIC_RESULT_GUIDES)) {
      if (lower.includes(classicCode)) {
        return {
          raw: errorMessage,
          category: classicGuide.category,
          code: classicCode,
          explanation: classicGuide.explanation,
          suggested_fix: classicGuide.suggested_fix,
        };
      }
    }

    return {
      raw: errorMessage,
      category: 'Unknown',
      code: 'UnparsedError',
      explanation: 'Could not match a standard Soroban HostError(Category, Code) pattern.',
      suggested_fix:
        'Check full RPC response, diagnostic events, and transaction XDR using simulate_transaction or inspect_xdr.',
    };
  }

  const category = normalizeErrorToken(hostMatch[1], /^sce/);
  const code = normalizeErrorToken(hostMatch[2], /^scec/);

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

  const categoryHint = CATEGORY_GUIDES[category];
  const codeHint = CODE_GUIDES[code];
  if (categoryHint || codeHint) {
    return {
      raw: errorMessage,
      category,
      code,
      explanation: [categoryHint, codeHint].filter(Boolean).join(' '),
      suggested_fix:
        'Inspect diagnostic events and failure_trace from simulate_transaction or get_transaction to pinpoint the failing contract call.',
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

export function extractSorobanErrorFromEvents(
  events: DecodedEvent[]
): SorobanErrorDiagnosis | undefined {
  for (const ev of events) {
    for (const item of [...ev.topics, ev.data]) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>;
        if (obj.type === 'contract' && typeof obj.code === 'number') {
          return decodeSorobanError(`HostError: Error(Contract, #${obj.code})`);
        }
        if (obj.type === 'system' && typeof obj.errorType === 'string') {
          const category = obj.errorType.replace(/^sce/, '');
          const code =
            typeof obj.value === 'string'
              ? obj.value.replace(/^scec/, '')
              : String(obj.code ?? 'Unknown');
          return decodeSorobanError(`HostError: Error(${category}, ${code})`);
        }
      }
      if (typeof item === 'string' && /Error\(\s*[A-Za-z0-9_]+\s*,/.test(item)) {
        return decodeSorobanError(item);
      }
    }
  }
  return undefined;
}

function formatScAddress(addr: xdr.ScAddress): string {
  try {
    return Address.fromScAddress(addr).toString();
  } catch {
    return addr.type;
  }
}

export interface DecodedTransactionResult {
  fee_charged: string;
  result_code: string;
  operation_results?: unknown[];
}

export function decodeTransactionResult(
  input: xdr.TransactionResult | string
): DecodedTransactionResult {
  let tr: xdr.TransactionResult;
  try {
    tr =
      typeof input === 'string'
        ? xdr.TransactionResult.fromXDR(input, 'base64')
        : input;
  } catch (err) {
    throw new XdrDecodeError(
      `Failed to decode TransactionResult XDR: ${(err as Error).message}`
    );
  }

  const res = tr.result;
  let operationResults: unknown[] | undefined;
  if (res.type === 'txSuccess' || res.type === 'txFailed') {
    operationResults = res.results.map((opRes) => toJsonSafe(opRes.toJson()));
  } else if (
    res.type === 'txFeeBumpInnerSuccess' ||
    res.type === 'txFeeBumpInnerFailed'
  ) {
    const inner = res.innerResultPair.result.result;
    if (inner.type === 'txSuccess' || inner.type === 'txFailed') {
      operationResults = inner.results.map((opRes) => toJsonSafe(opRes.toJson()));
    }
  }

  return {
    fee_charged: tr.feeCharged.toString(),
    result_code: res.type,
    ...(operationResults ? { operation_results: operationResults } : {}),
  };
}

export interface DecodedTransactionMeta {
  version: string;
  diagnostic_events: DecodedEvent[];
  contract_events: unknown[];
  return_value?: unknown;
}

export function decodeTransactionMeta(
  input: xdr.TransactionMeta | string
): DecodedTransactionMeta {
  let meta: xdr.TransactionMeta;
  try {
    meta =
      typeof input === 'string'
        ? xdr.TransactionMeta.fromXDR(input, 'base64')
        : input;
  } catch (err) {
    throw new XdrDecodeError(
      `Failed to decode TransactionMeta XDR: ${(err as Error).message}`
    );
  }

  let diagnosticEvents: DecodedEvent[] = [];
  let contractEvents: unknown[] = [];
  let returnValue: unknown;

  if (meta.type === 'v3') {
    const sorobanMeta = meta.v3.sorobanMeta;
    if (sorobanMeta) {
      diagnosticEvents = decodeDiagnosticEvents(sorobanMeta.diagnosticEvents);
      contractEvents = sorobanMeta.events.map((ev) => ({
        type: ev.type.name,
        ...(ev.contractId
          ? { contract_id: StrKey.encodeContract(Buffer.from(ev.contractId.value)) }
          : {}),
        ...(ev.body.type === 'v0'
          ? {
              topics: ev.body.v0.topics.map((t) => decodeScVal(t)),
              data: decodeScVal(ev.body.v0.data),
            }
          : {}),
      }));
      returnValue = decodeScVal(sorobanMeta.returnValue);
    }
  } else if (meta.type === 'v4') {
    diagnosticEvents = decodeDiagnosticEvents(meta.v4.diagnosticEvents);
    for (const opMeta of meta.v4.operations) {
      for (const ev of opMeta.events) {
        contractEvents.push({
          type: ev.type.name,
          ...(ev.contractId
            ? { contract_id: StrKey.encodeContract(Buffer.from(ev.contractId.value)) }
            : {}),
          ...(ev.body.type === 'v0'
            ? {
                topics: ev.body.v0.topics.map((t) => decodeScVal(t)),
                data: decodeScVal(ev.body.v0.data),
              }
            : {}),
        });
      }
    }
    if (meta.v4.sorobanMeta?.returnValue) {
      returnValue = decodeScVal(meta.v4.sorobanMeta.returnValue);
    }
  }

  return {
    version: meta.type,
    diagnostic_events: diagnosticEvents,
    contract_events: contractEvents,
    ...(returnValue !== undefined ? { return_value: returnValue } : {}),
  };
}

export interface DecodedAuthorizedInvocation {
  function_type: string;
  contract_id?: string;
  function_name?: string;
  args?: unknown[];
  sub_invocations: DecodedAuthorizedInvocation[];
}

function decodeAuthorizedInvocation(
  inv: xdr.SorobanAuthorizedInvocation
): DecodedAuthorizedInvocation {
  const fn = inv.function;
  const subInvocations = inv.subInvocations.map(decodeAuthorizedInvocation);

  if (fn.type === 'sorobanAuthorizedFunctionTypeContractFn') {
    const cf = fn.contractFn;
    return {
      function_type: fn.type,
      contract_id: formatScAddress(cf.contractAddress),
      function_name: cf.functionName.toString(),
      args: cf.args.map((a) => decodeScVal(a)),
      sub_invocations: subInvocations,
    };
  }

  return {
    function_type: fn.type,
    sub_invocations: subInvocations,
  };
}

export interface DecodedSorobanAuthEntry {
  credentials_type: string;
  address?: string;
  nonce?: string;
  signature_expiration_ledger?: number;
  root_invocation: DecodedAuthorizedInvocation;
}

export function decodeSorobanAuthEntry(
  input: xdr.SorobanAuthorizationEntry | string
): DecodedSorobanAuthEntry {
  let entry: xdr.SorobanAuthorizationEntry;
  try {
    entry =
      typeof input === 'string'
        ? xdr.SorobanAuthorizationEntry.fromXDR(input, 'base64')
        : input;
  } catch (err) {
    throw new XdrDecodeError(
      `Failed to decode SorobanAuthorizationEntry XDR: ${(err as Error).message}`
    );
  }

  const creds = entry.credentials;
  const result: DecodedSorobanAuthEntry = {
    credentials_type: creds.type,
    root_invocation: decodeAuthorizedInvocation(entry.rootInvocation),
  };

  if (creds.type === 'sorobanCredentialsAddress') {
    result.address = formatScAddress(creds.address.address);
    result.nonce = creds.address.nonce.toString();
    result.signature_expiration_ledger = creds.address.signatureExpirationLedger;
  } else if (creds.type === 'sorobanCredentialsAddressV2') {
    result.address = formatScAddress(creds.addressV2.address);
    result.nonce = creds.addressV2.nonce.toString();
    result.signature_expiration_ledger =
      creds.addressV2.signatureExpirationLedger;
  } else if (creds.type === 'sorobanCredentialsAddressWithDelegates') {
    const addrCreds = creds.addressWithDelegates.addressCredentials;
    result.address = formatScAddress(addrCreds.address);
    result.nonce = addrCreds.nonce.toString();
    result.signature_expiration_ledger = addrCreds.signatureExpirationLedger;
  }

  return result;
}

function parseBytesInput(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (typeof value !== 'string') {
    throw new Error('Expected hex or base64 string for bytes');
  }
  const trimmed = value.trim();
  const hexCandidate = trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
  if (/^[0-9a-fA-F]+$/.test(hexCandidate) && hexCandidate.length % 2 === 0) {
    return Buffer.from(hexCandidate, 'hex');
  }
  return Buffer.from(trimmed, 'base64');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array) &&
    !Buffer.isBuffer(value) &&
    !(value instanceof Date)
  );
}

function isTypedValueWrapper(
  value: unknown
): value is { value: unknown; type: string } {
  if (!isPlainObject(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    'value' in value &&
    typeof value.type === 'string' &&
    keys.every((k) => k === 'value' || k === 'type')
  );
}

function encodeMapEntries(
  entries: Array<[unknown, unknown]>,
  keyType?: string,
  valType?: string
): xdr.ScVal {
  return xdr.ScVal.scvMap(
    entries.map(
      ([k, v]) =>
        new xdr.ScMapEntry({
          key: convertJsonToScVal(k, keyType),
          val: convertJsonToScVal(v, valType),
        })
    )
  );
}

export function convertJsonToScVal(
  value: unknown,
  typeHint?: string
): xdr.ScVal {
  try {
    if (!typeHint) {
      if (isTypedValueWrapper(value)) {
        return convertJsonToScVal(value.value, value.type);
      }
      if (
        typeof value === 'string' &&
        (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))
      ) {
        return new Address(value).toScVal();
      }
      if (Array.isArray(value)) {
        return xdr.ScVal.scvVec(value.map((item) => convertJsonToScVal(item)));
      }
      if (isPlainObject(value)) {
        const sortedEntries = Object.entries(value).sort(([a], [b]) =>
          a.localeCompare(b)
        );
        return encodeMapEntries(sortedEntries, 'symbol', undefined);
      }
      return nativeToScVal(value);
    }

    const trimmedHint = typeHint.trim();
    const vecMatch = trimmedHint.match(/^Vec<(.+)>$/i);
    if (trimmedHint === 'vec' || vecMatch) {
      if (!Array.isArray(value)) {
        throw new Error(`Expected array for ${trimmedHint}`);
      }
      const elemType = vecMatch?.[1]?.trim();
      return xdr.ScVal.scvVec(
        value.map((item) => convertJsonToScVal(item, elemType))
      );
    }

    const optionMatch = trimmedHint.match(/^Option<(.+)>$/i);
    if (trimmedHint === 'option' || optionMatch) {
      if (value === null || value === undefined) {
        return xdr.ScVal.scvVoid();
      }
      return convertJsonToScVal(value, optionMatch?.[1]?.trim());
    }

    const mapMatch = trimmedHint.match(/^Map<\s*([^,]+)\s*,\s*(.+)\s*>$/i);
    if (trimmedHint === 'map' || mapMatch) {
      const keyType = mapMatch?.[1]?.trim();
      const valType = mapMatch?.[2]?.trim();
      if (Array.isArray(value)) {
        const pairs = value.map((pair) => {
          if (!Array.isArray(pair) || pair.length !== 2) {
            throw new Error('Expected [key, value] pairs for map array');
          }
          return [pair[0], pair[1]] as [unknown, unknown];
        });
        return encodeMapEntries(pairs, keyType, valType);
      }
      if (isPlainObject(value)) {
        return encodeMapEntries(Object.entries(value), keyType, valType);
      }
      throw new Error(`Expected object or [key, value][] for ${trimmedHint}`);
    }

    switch (trimmedHint) {
      case 'address':
        return new Address(String(value)).toScVal();
      case 'muxed_address':
        return Address.fromString(String(value)).toScVal();
      case 'symbol':
        return xdr.ScVal.scvSymbol(String(value));
      case 'string':
        return xdr.ScVal.scvString(String(value));
      case 'bool':
        return xdr.ScVal.scvBool(Boolean(value));
      case 'void':
        return xdr.ScVal.scvVoid();
      case 'u32':
      case 'i32':
        return nativeToScVal(Number(value), { type: trimmedHint });
      case 'u64':
      case 'i64':
      case 'u128':
      case 'i128':
      case 'u256':
      case 'i256':
      case 'timepoint':
      case 'duration':
        return nativeToScVal(BigInt(String(value)), { type: trimmedHint });
      case 'bytes':
      case 'bytesN':
        return xdr.ScVal.scvBytes(parseBytesInput(value));
      case 'struct': {
        if (!isPlainObject(value)) {
          throw new Error('Expected plain object for struct');
        }
        const sortedEntries = Object.entries(value).sort(([a], [b]) =>
          a.localeCompare(b)
        );
        return encodeMapEntries(sortedEntries, 'symbol', undefined);
      }
      case 'enum':
      case 'union': {
        if (typeof value === 'string') {
          return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(value)]);
        }
        if (Array.isArray(value) && value.length >= 1) {
          const [tag, ...rest] = value;
          return xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol(String(tag)),
            ...rest.map((item) => convertJsonToScVal(item)),
          ]);
        }
        if (isPlainObject(value) && typeof value.tag === 'string') {
          const values = Array.isArray(value.values) ? value.values : [];
          return xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol(value.tag),
            ...values.map((item) => convertJsonToScVal(item)),
          ]);
        }
        throw new Error(
          'Expected variant string, [tag, ...values], or { tag, values? } for enum/union'
        );
      }
      default:
        return nativeToScVal(value, { type: trimmedHint as never });
    }
  } catch (err) {
    throw new ValidationError(
      `Failed to convert value to ScVal${typeHint ? ` (type: ${typeHint})` : ''}: ${(err as Error).message}`,
      { value, typeHint }
    );
  }
}

function splitTopLevelTypeArgs(input: string): string[] {
  const parts: string[] = [];
  let depthAngle = 0;
  let depthParen = 0;
  let current = '';

  for (const ch of input) {
    if (ch === '<') depthAngle += 1;
    else if (ch === '>') depthAngle -= 1;
    else if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen -= 1;

    if (ch === ',' && depthAngle === 0 && depthParen === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * Converts a JSON value to an xdr.ScVal using a contractspecv0 type string
 * (e.g. "Vec<address>", "Option<i128>", "(u32, symbol)", "BytesN<32>", or a custom UDT name)
 * and optional ContractSpecResult for resolving custom structs, enums, and unions.
 */
export function convertJsonToScValWithSpec(
  value: unknown,
  typeSpec: string,
  spec?: ContractSpecResult
): xdr.ScVal {
  const trimmed = typeSpec.trim();

  const vecMatch = trimmed.match(/^Vec<(.+)>$/i);
  if (vecMatch) {
    if (!Array.isArray(value)) {
      throw new ValidationError(`Expected array for ${trimmed}`, {
        value,
        typeSpec: trimmed,
      });
    }
    const elemType = vecMatch[1].trim();
    return xdr.ScVal.scvVec(
      value.map((item) => convertJsonToScValWithSpec(item, elemType, spec))
    );
  }

  const optionMatch = trimmed.match(/^Option<(.+)>$/i);
  if (optionMatch) {
    if (value === null || value === undefined) {
      return xdr.ScVal.scvVoid();
    }
    return convertJsonToScValWithSpec(value, optionMatch[1].trim(), spec);
  }

  const mapMatch = trimmed.match(/^Map<(.+)>$/i);
  if (mapMatch) {
    const typeArgs = splitTopLevelTypeArgs(mapMatch[1]);
    if (typeArgs.length !== 2) {
      throw new ValidationError(`Invalid Map type spec: ${trimmed}`);
    }
    const [keyType, valType] = typeArgs;
    let entries: Array<[unknown, unknown]>;
    if (Array.isArray(value)) {
      entries = value.map((pair) => {
        if (!Array.isArray(pair) || pair.length !== 2) {
          throw new ValidationError(
            `Expected [key, value] pairs for ${trimmed}`
          );
        }
        return [pair[0], pair[1]];
      });
    } else if (isPlainObject(value)) {
      entries = Object.entries(value);
    } else {
      throw new ValidationError(
        `Expected object or [key, value][] for ${trimmed}`
      );
    }
    return xdr.ScVal.scvMap(
      entries.map(
        ([k, v]) =>
          new xdr.ScMapEntry({
            key: convertJsonToScValWithSpec(k, keyType, spec),
            val: convertJsonToScValWithSpec(v, valType, spec),
          })
      )
    );
  }

  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) {
      return xdr.ScVal.scvVoid();
    }
    const elemTypes = splitTopLevelTypeArgs(inner);
    if (!Array.isArray(value) || value.length !== elemTypes.length) {
      throw new ValidationError(
        `Expected tuple array of length ${elemTypes.length} for ${trimmed}`,
        { value, typeSpec: trimmed }
      );
    }
    return xdr.ScVal.scvVec(
      elemTypes.map((t, i) => convertJsonToScValWithSpec(value[i], t, spec))
    );
  }

  const bytesNMatch = trimmed.match(/^BytesN<(\d+)>$/i);
  if (bytesNMatch) {
    const expectedLen = Number(bytesNMatch[1]);
    const buf = parseBytesInput(value);
    if (buf.length !== expectedLen) {
      throw new ValidationError(
        `Expected ${expectedLen} bytes for ${trimmed}, got ${buf.length}`,
        { typeSpec: trimmed, actualLength: buf.length }
      );
    }
    return xdr.ScVal.scvBytes(buf);
  }

  if (spec) {
    const structDef = spec.structs.find((s) => s.name === trimmed);
    if (structDef) {
      if (!isPlainObject(value)) {
        throw new ValidationError(
          `Expected plain object for struct ${trimmed}`,
          { value, typeSpec: trimmed }
        );
      }
      const sortedFields = [...structDef.fields].sort((a, b) =>
        a.name.localeCompare(b.name)
      );
      const entries = sortedFields.map((field) => {
        const hasField = Object.prototype.hasOwnProperty.call(value, field.name);
        if (!hasField && !/^Option<.+>$/i.test(field.type)) {
          throw new ValidationError(
            `Missing required field "${field.name}" (${field.type}) for struct ${trimmed}`,
            { struct: trimmed, missingField: field.name }
          );
        }
        return new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol(field.name),
          val: convertJsonToScValWithSpec(value[field.name], field.type, spec),
        });
      });
      return xdr.ScVal.scvMap(entries);
    }

    const enumDef = spec.enums.find((e) => e.name === trimmed);
    if (enumDef) {
      const matched =
        typeof value === 'string'
          ? enumDef.cases.find((c) => c.name === value)
          : typeof value === 'number'
            ? enumDef.cases.find((c) => c.value === value)
            : undefined;
      if (!matched) {
        throw new ValidationError(
          `Invalid enum value for ${trimmed}. Expected one of: ${enumDef.cases.map((c) => `${c.name}(${c.value})`).join(', ')}`,
          { value, enum: trimmed }
        );
      }
      return xdr.ScVal.scvU32(matched.value);
    }

    const unionDef = spec.unions.find((u) => u.name === trimmed);
    if (unionDef) {
      let tag: string;
      let rawVals: unknown[] = [];

      if (typeof value === 'string') {
        tag = value;
      } else if (Array.isArray(value) && value.length >= 1) {
        tag = String(value[0]);
        rawVals = value.slice(1);
      } else if (isPlainObject(value) && typeof value.tag === 'string') {
        tag = value.tag;
        rawVals = Array.isArray(value.values) ? value.values : [];
      } else {
        throw new ValidationError(
          `Expected variant string, [tag, ...values], or { tag, values? } for union ${trimmed}`,
          { value, union: trimmed }
        );
      }

      const caseDef = unionDef.cases.find((c) => c.name === tag);
      if (!caseDef) {
        throw new ValidationError(
          `Unknown union case "${tag}" for ${trimmed}. Expected one of: ${unionDef.cases.map((c) => c.name).join(', ')}`,
          { tag, union: trimmed }
        );
      }

      const expectedTypes = caseDef.types ?? [];
      if (rawVals.length !== expectedTypes.length) {
        throw new ValidationError(
          `Union case ${trimmed}::${tag} expects ${expectedTypes.length} value(s), got ${rawVals.length}`,
          { union: trimmed, tag, expectedTypes }
        );
      }

      return xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol(tag),
        ...expectedTypes.map((t, i) =>
          convertJsonToScValWithSpec(rawVals[i], t, spec)
        ),
      ]);
    }
  }

  return convertJsonToScVal(value, trimmed);
}
