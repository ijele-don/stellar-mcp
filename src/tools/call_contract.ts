import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { z } from 'zod';

import { NetworkError, ValidationError, XdrDecodeError } from '../errors.js';
import {
  type ContractSpecResult,
  fetchContractSpecFromNetwork,
} from '../services/contract-spec.js';
import { buildFailureTrace } from '../services/failure-trace.js';
import { getSorobanServer, resolveNetworkConfig } from '../services/networks.js';
import {
  convertJsonToScVal,
  convertJsonToScValWithSpec,
  decodeDiagnosticEvents,
  decodeScVal,
  decodeSorobanAuthEntry,
  decodeSorobanError,
} from '../services/xdr-decoder.js';
import {
  AccountIdSchema,
  ContractIdSchema,
  NetworkOverrideSchema,
} from './schemas.js';

export const CallContractInputSchema = z.object({
  contract_id: ContractIdSchema,
  method: z.string().min(1, 'Method name cannot be empty'),
  args: z
    .array(z.unknown())
    .optional()
    .default([])
    .describe(
      'Contract arguments as plain JSON values (auto-typed via contractspecv0 ABI) or { value, type } objects'
    ),
  source_account: AccountIdSchema.optional().describe(
    'Optional G... source account for simulation; defaults to an ephemeral read-only account'
  ),
  network: NetworkOverrideSchema,
});

export type CallContractInput = z.infer<typeof CallContractInputSchema>;

function isTypedArgWrapper(
  arg: unknown
): arg is { value: unknown; type: string } {
  if (typeof arg !== 'object' || arg === null || Array.isArray(arg)) {
    return false;
  }
  const obj = arg as Record<string, unknown>;
  const keys = Object.keys(obj);
  return (
    'value' in obj &&
    typeof obj.type === 'string' &&
    keys.every((k) => k === 'value' || k === 'type')
  );
}

/**
 * Executes a read-only Soroban contract call via simulation, automatically
 * validating the method/arguments against the contract's contractspecv0 ABI.
 */
export async function callContract(input: CallContractInput) {
  const { network, networkPassphrase } = resolveNetworkConfig(input.network);
  const server = getSorobanServer(network);

  let spec: ContractSpecResult | undefined;
  try {
    spec = await fetchContractSpecFromNetwork(input.contract_id, network);
  } catch (err) {
    if (!(err instanceof XdrDecodeError)) {
      throw err;
    }
    // Contract has no contractspecv0 section; fall back to untyped/explicit-hint encoding.
  }

  let scArgs: xdr.ScVal[];
  let returnTypes: string[] | undefined;

  if (spec) {
    const fnSpec = spec.functions.find((f) => f.name === input.method);
    if (!fnSpec) {
      const available = spec.functions.map((f) => f.name).join(', ');
      throw new ValidationError(
        `Method "${input.method}" not found on contract ${input.contract_id}. Available methods: ${available || '(none)'}`,
        { contract_id: input.contract_id, method: input.method }
      );
    }

    if (input.args.length !== fnSpec.inputs.length) {
      const sig = fnSpec.inputs.map((i) => `${i.name}: ${i.type}`).join(', ');
      throw new ValidationError(
        `Method "${input.method}(${sig})" expects ${fnSpec.inputs.length} argument(s), got ${input.args.length}.`,
        {
          contract_id: input.contract_id,
          method: input.method,
          expected_inputs: fnSpec.inputs,
        }
      );
    }

    returnTypes = fnSpec.outputs;
    scArgs = input.args.map((arg, idx) => {
      const expectedType = fnSpec.inputs[idx].type;
      if (isTypedArgWrapper(arg)) {
        return convertJsonToScValWithSpec(arg.value, arg.type, spec);
      }
      return convertJsonToScValWithSpec(arg, expectedType, spec);
    });
  } else {
    scArgs = input.args.map((arg) =>
      isTypedArgWrapper(arg)
        ? convertJsonToScVal(arg.value, arg.type)
        : convertJsonToScVal(arg)
    );
  }

  const sourceId = input.source_account ?? Keypair.random().publicKey();
  const contract = new Contract(input.contract_id);
  const tx = new TransactionBuilder(new Account(sourceId, '0'), {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contract.call(input.method, ...scArgs))
    .setTimeout(30)
    .build();

  let simRes: rpc.Api.SimulateTransactionResponse;
  try {
    simRes = await server.simulateTransaction(tx);
  } catch (err) {
    throw new NetworkError(
      `Soroban RPC simulateTransaction failed on ${network}: ${(err as Error).message}`,
      { contract_id: input.contract_id, method: input.method, network }
    );
  }

  if (rpc.Api.isSimulationRestore(simRes)) {
    const restoreRes = simRes as rpc.Api.SimulateTransactionRestoreResponse;
    return {
      status: 'restore_needed' as const,
      network,
      contract_id: input.contract_id,
      method: input.method,
      min_resource_fee_stroops: restoreRes.minResourceFee,
      restore_preamble: {
        min_resource_fee: restoreRes.restorePreamble.minResourceFee,
        transaction_data_xdr: restoreRes.restorePreamble.transactionData
          .build()
          .toXDR('base64'),
      },
      explanation:
        'One or more required ledger entries have expired/been archived and must be restored before this call can succeed.',
    };
  }

  if (rpc.Api.isSimulationError(simRes)) {
    const errRes = simRes as rpc.Api.SimulateTransactionErrorResponse;
    let diagnosis = decodeSorobanError(errRes.error);
    const events = errRes.events ? decodeDiagnosticEvents(errRes.events) : [];
    const failureTrace = buildFailureTrace(events, diagnosis);

    if (diagnosis.contract_error_code !== undefined) {
      const failingContractId = failureTrace?.failing_contract_id;
      let targetSpec = spec;
      let targetContractId = input.contract_id;

      if (failingContractId && failingContractId !== input.contract_id) {
        try {
          targetSpec = await fetchContractSpecFromNetwork(
            failingContractId,
            network
          );
          targetContractId = failingContractId;
        } catch {
          // Fall back to root contract spec if sub-contract lookup fails.
        }
      }

      if (targetSpec) {
        const matched = targetSpec.error_codes.find(
          (e) => e.value === diagnosis.contract_error_code
        );
        if (matched) {
          diagnosis = {
            ...diagnosis,
            explanation: `Contract ${targetContractId} returned error #${matched.value}: ${matched.name}${matched.doc ? ` — ${matched.doc}` : ''}`,
          };
        }
      }
    }

    return {
      status: 'error' as const,
      network,
      contract_id: input.contract_id,
      method: input.method,
      error: errRes.error,
      diagnosis,
      ...(failureTrace ? { failure_trace: failureTrace } : {}),
      events,
    };
  }

  const okRes = simRes as rpc.Api.SimulateTransactionSuccessResponse;
  const resources = okRes.transactionData.build().resources;
  const auth = (okRes.result?.auth ?? []).map((a) => decodeSorobanAuthEntry(a));

  return {
    status: 'success' as const,
    network,
    contract_id: input.contract_id,
    method: input.method,
    ...(returnTypes ? { return_types: returnTypes } : {}),
    ...(okRes.result?.retval
      ? { return_value: decodeScVal(okRes.result.retval) }
      : {}),
    latest_ledger: okRes.latestLedger,
    min_resource_fee_stroops: okRes.minResourceFee,
    cost: {
      cpu_instructions: String(resources.instructions),
      read_bytes: resources.diskReadBytes,
      write_bytes: resources.writeBytes,
    },
    auth,
    events: okRes.events ? decodeDiagnosticEvents(okRes.events) : [],
  };
}
