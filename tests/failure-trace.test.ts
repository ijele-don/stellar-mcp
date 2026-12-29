import { describe, expect, it } from 'vitest';

import { buildFailureTrace } from '../src/services/failure-trace.js';
import {
  type DecodedEvent,
  decodeSorobanError,
} from '../src/services/xdr-decoder.js';

describe('failure-trace service', () => {
  const ROOT_CONTRACT =
    'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
  const SUB_CONTRACT =
    'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4';

  it('returns undefined when events are empty', () => {
    expect(buildFailureTrace([])).toBeUndefined();
  });

  it('reconstructs nested cross-contract call chain and pinpoints failing sub-contract', () => {
    const events: DecodedEvent[] = [
      {
        type: 'diagnostic',
        contract_id: ROOT_CONTRACT,
        topics: ['fn_call', ROOT_CONTRACT, 'swap'],
        data: ['100'],
        in_successful_contract_call: false,
      },
      {
        type: 'diagnostic',
        contract_id: SUB_CONTRACT,
        topics: ['fn_call', SUB_CONTRACT, 'transfer'],
        data: ['100'],
        in_successful_contract_call: false,
      },
      {
        type: 'diagnostic',
        contract_id: SUB_CONTRACT,
        topics: ['error', { type: 'contract', code: 4 }],
        data: 'insufficient balance',
        in_successful_contract_call: false,
      },
    ];

    const diagnosis = decodeSorobanError('HostError: Error(Contract, #4)');
    const trace = buildFailureTrace(events, diagnosis);

    expect(trace).toBeDefined();
    expect(trace?.failing_contract_id).toBe(SUB_CONTRACT);
    expect(trace?.failing_function).toBe('transfer');
    expect(trace?.failing_step).toBe('contract_logic');
    expect(trace?.total_calls_observed).toBe(2);
    expect(trace?.call_chain).toHaveLength(2);
    expect(trace?.call_chain[0].function_name).toBe('swap');
    expect(trace?.call_chain[1].function_name).toBe('transfer');
    expect(trace?.error_events).toHaveLength(1);
    expect(trace?.error_events[0].contract_id).toBe(SUB_CONTRACT);
    expect(trace?.trace_summary).toContain('swap');
    expect(trace?.trace_summary).toContain('transfer');
    expect(trace?.trace_summary).toContain('contract_logic');
  });

  it('handles fn_return unwinding before a subsequent sibling call fails', () => {
    const events: DecodedEvent[] = [
      {
        type: 'diagnostic',
        contract_id: ROOT_CONTRACT,
        topics: ['fn_call', ROOT_CONTRACT, 'execute'],
        data: [],
        in_successful_contract_call: false,
      },
      {
        type: 'diagnostic',
        contract_id: SUB_CONTRACT,
        topics: ['fn_call', SUB_CONTRACT, 'decimals'],
        data: [],
        in_successful_contract_call: true,
      },
      {
        type: 'diagnostic',
        contract_id: SUB_CONTRACT,
        topics: ['fn_return', 'decimals'],
        data: 7,
        in_successful_contract_call: true,
      },
      {
        type: 'diagnostic',
        contract_id: ROOT_CONTRACT,
        topics: [
          'error',
          { type: 'system', errorType: 'sceAuth', value: 'scecInvalidAction' },
        ],
        data: null,
        in_successful_contract_call: false,
      },
    ];

    const diagnosis = decodeSorobanError('HostError: Error(Auth, InvalidAction)');
    const trace = buildFailureTrace(events, diagnosis);

    expect(trace?.failing_contract_id).toBe(ROOT_CONTRACT);
    expect(trace?.failing_function).toBe('execute');
    expect(trace?.failing_step).toBe('auth');
    expect(trace?.call_chain).toHaveLength(1);
    expect(trace?.total_calls_observed).toBe(2);
  });
});
