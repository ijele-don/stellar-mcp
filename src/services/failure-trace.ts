import { StrKey } from '@stellar/stellar-sdk';

import {
  type DecodedEvent,
  type SorobanErrorDiagnosis,
  decodeSorobanError,
} from './xdr-decoder.js';

export interface CallFrame {
  contract_id?: string;
  function_name: string;
  args?: unknown;
  depth: number;
}

export interface FailureErrorEvent {
  contract_id?: string;
  function_name?: string;
  error: string;
  details?: unknown;
}

export type FailingStepCategory =
  | 'auth'
  | 'storage'
  | 'budget'
  | 'contract_logic'
  | 'wasm_vm'
  | 'value_encoding'
  | 'host'
  | 'unknown';

export interface FailureTrace {
  failing_contract_id?: string;
  failing_function?: string;
  failing_step: FailingStepCategory;
  call_chain: CallFrame[];
  error_events: FailureErrorEvent[];
  total_calls_observed: number;
  trace_summary: string;
}

function tryEncodeContractId(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    if (StrKey.isValidContract(raw)) {
      return raw;
    }
    const hex = raw.startsWith('0x') ? raw.slice(2) : raw;
    if (/^[0-9a-fA-F]{64}$/.test(hex)) {
      try {
        return StrKey.encodeContract(Buffer.from(hex, 'hex'));
      } catch {
        return undefined;
      }
    }
    try {
      const buf = Buffer.from(raw, 'base64');
      if (buf.length === 32) {
        return StrKey.encodeContract(buf);
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  if (raw instanceof Uint8Array && raw.length === 32) {
    try {
      return StrKey.encodeContract(Buffer.from(raw));
    } catch {
      return undefined;
    }
  }

  return undefined;
}

function formatErrorObject(item: Record<string, unknown>): string | undefined {
  if (item.type === 'contract' && typeof item.code === 'number') {
    return `Error(Contract, #${item.code})`;
  }
  if (item.type === 'system' && typeof item.errorType === 'string') {
    const category = item.errorType.replace(/^sce/, '');
    const code =
      typeof item.value === 'string'
        ? item.value.replace(/^scec/, '')
        : String(item.code ?? 'Unknown');
    return `Error(${category}, ${code})`;
  }
  return undefined;
}

function extractEventError(ev: DecodedEvent): {
  error: string;
  details?: unknown;
} | undefined {
  const isErrorTopic = ev.topics[0] === 'error';

  for (const item of [...ev.topics, ev.data]) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const formatted = formatErrorObject(item as Record<string, unknown>);
      if (formatted) {
        return { error: formatted, details: ev.data };
      }
    }
    if (typeof item === 'string' && /Error\(\s*[A-Za-z0-9_]+\s*,/.test(item)) {
      return { error: item, details: ev.data };
    }
  }

  if (isErrorTopic) {
    return {
      error:
        typeof ev.data === 'string'
          ? ev.data
          : ev.topics.slice(1).map(String).join(': ') || 'DiagnosticError',
      details: ev.data,
    };
  }

  return undefined;
}

function classifyFailingStep(
  diagnosis?: SorobanErrorDiagnosis,
  errorEvents?: FailureErrorEvent[]
): FailingStepCategory {
  let category = diagnosis?.category;
  if (!category && errorEvents && errorEvents.length > 0) {
    const parsed = decodeSorobanError(errorEvents[0].error);
    if (parsed.category !== 'Unknown') {
      category = parsed.category;
    }
  }

  switch (category) {
    case 'Auth':
      return 'auth';
    case 'Storage':
      return 'storage';
    case 'Budget':
      return 'budget';
    case 'Contract':
      return 'contract_logic';
    case 'WasmVm':
      return 'wasm_vm';
    case 'Value':
    case 'Object':
      return 'value_encoding';
    case 'Context':
    case 'Crypto':
    case 'Events':
      return 'host';
    default:
      return 'unknown';
  }
}

function formatFrameLabel(frame: {
  contract_id?: string;
  function_name?: string;
}): string {
  const cid = frame.contract_id
    ? frame.contract_id.length > 12
      ? `${frame.contract_id.slice(0, 6)}...${frame.contract_id.slice(-4)}`
      : frame.contract_id
    : 'unknown';
  return frame.function_name ? `${cid}::${frame.function_name}` : cid;
}

/**
 * Reconstructs a cross-contract call chain and pinpoints the failing contract,
 * function, and host subsystem from Soroban diagnostic events.
 */
export function buildFailureTrace(
  events: DecodedEvent[],
  diagnosis?: SorobanErrorDiagnosis
): FailureTrace | undefined {
  if (events.length === 0) {
    return undefined;
  }

  const stack: CallFrame[] = [];
  const errorEvents: FailureErrorEvent[] = [];
  let failureStackSnapshot: CallFrame[] | undefined;
  let totalCallsObserved = 0;

  for (const ev of events) {
    const topic0 = ev.topics[0];

    if (topic0 === 'fn_call') {
      const contractId =
        tryEncodeContractId(ev.topics[1]) ?? ev.contract_id;
      const rawFn =
        typeof ev.topics[2] === 'string'
          ? ev.topics[2]
          : typeof ev.topics[1] === 'string' && !tryEncodeContractId(ev.topics[1])
            ? ev.topics[1]
            : 'unknown';

      totalCallsObserved += 1;
      stack.push({
        ...(contractId ? { contract_id: contractId } : {}),
        function_name: rawFn,
        ...(ev.data !== undefined ? { args: ev.data } : {}),
        depth: stack.length,
      });
      continue;
    }

    if (topic0 === 'fn_return') {
      if (stack.length > 0) {
        stack.pop();
      }
      continue;
    }

    const errInfo = extractEventError(ev);
    if (errInfo) {
      const top = stack[stack.length - 1];
      errorEvents.push({
        ...(top?.contract_id ?? ev.contract_id
          ? { contract_id: top?.contract_id ?? ev.contract_id }
          : {}),
        ...(top?.function_name ? { function_name: top.function_name } : {}),
        error: errInfo.error,
        ...(errInfo.details !== undefined ? { details: errInfo.details } : {}),
      });

      if (
        stack.length > 0 &&
        (!failureStackSnapshot || stack.length >= failureStackSnapshot.length)
      ) {
        failureStackSnapshot = stack.map((f) => ({ ...f }));
      }
    }
  }

  const callChain =
    failureStackSnapshot ??
    (stack.length > 0 ? stack.map((f) => ({ ...f })) : []);

  const deepestFrame =
    callChain.length > 0 ? callChain[callChain.length - 1] : undefined;
  const lastFailedEvent = [...events]
    .reverse()
    .find((e) => e.in_successful_contract_call === false && e.contract_id);

  const failingContractId =
    deepestFrame?.contract_id ??
    errorEvents[0]?.contract_id ??
    lastFailedEvent?.contract_id;
  const failingFunction =
    deepestFrame?.function_name ?? errorEvents[0]?.function_name;
  const failingStep = classifyFailingStep(diagnosis, errorEvents);

  const chainStr =
    callChain.length > 0
      ? callChain.map((f) => formatFrameLabel(f)).join(' -> ')
      : failingContractId
        ? formatFrameLabel({
            contract_id: failingContractId,
            function_name: failingFunction,
          })
        : 'unknown call';

  const errorLabel =
    diagnosis?.code && diagnosis.category !== 'Unknown'
      ? `Error(${diagnosis.category}, ${diagnosis.code})`
      : errorEvents[0]?.error ?? diagnosis?.raw ?? 'unknown error';

  const traceSummary = `${chainStr} failed in ${formatFrameLabel({
    contract_id: failingContractId,
    function_name: failingFunction,
  })} [${failingStep}] (${errorLabel})`;

  return {
    ...(failingContractId ? { failing_contract_id: failingContractId } : {}),
    ...(failingFunction ? { failing_function: failingFunction } : {}),
    failing_step: failingStep,
    call_chain: callChain,
    error_events: errorEvents,
    total_calls_observed: totalCallsObserved,
    trace_summary: traceSummary,
  };
}
