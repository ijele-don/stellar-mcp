import { Transaction, TransactionBuilder, rpc } from '@stellar/stellar-sdk';
import { z } from 'zod';

import { NetworkError, XdrDecodeError } from '../errors.js';
import { fetchContractSpecFromNetwork } from '../services/contract-spec.js';
import { buildFailureTrace } from '../services/failure-trace.js';
import { getSorobanServer, resolveNetworkConfig } from '../services/networks.js';
import {
  decodeDiagnosticEvents,
  decodeLedgerKey,
  decodeScVal,
  decodeSorobanAuthEntry,
  decodeSorobanError,
} from '../services/xdr-decoder.js';
import { ContractIdSchema, NetworkOverrideSchema } from './schemas.js';

export const SimulateTransactionInputSchema = z.object({
  xdr: z.string().min(1, 'Transaction XDR cannot be empty').describe('Base64-encoded TransactionEnvelope XDR'),
  contract_id: ContractIdSchema.optional().describe('Optional contract ID for enriching custom #[contracterror] codes'),
  network: NetworkOverrideSchema,
});

export type SimulateTransactionInput = z.infer<
  typeof SimulateTransactionInputSchema
>;

export async function simulateTransaction(input: SimulateTransactionInput) {
  const { network, networkPassphrase } = resolveNetworkConfig(input.network);
  const server = getSorobanServer(network);

  let tx;
  try {
    tx = TransactionBuilder.fromXDR(input.xdr, networkPassphrase);
  } catch (err) {
    throw new XdrDecodeError(
      `Failed to parse TransactionEnvelope XDR: ${(err as Error).message}`
    );
  }

  let simRes: rpc.Api.SimulateTransactionResponse;
  try {
    simRes = await server.simulateTransaction(tx);
  } catch (err) {
    throw new NetworkError(
      `Soroban RPC simulateTransaction failed on ${network}: ${(err as Error).message}`,
      { network }
    );
  }

  if (rpc.Api.isSimulationRestore(simRes)) {
    const restoreRes = simRes as rpc.Api.SimulateTransactionRestoreResponse;
    return {
      status: 'restore_needed' as const,
      network,
      min_resource_fee_stroops: restoreRes.minResourceFee,
      restore_preamble: {
        min_resource_fee: restoreRes.restorePreamble.minResourceFee,
        transaction_data_xdr: restoreRes.restorePreamble.transactionData
          .build()
          .toXDR('base64'),
      },
      explanation:
        'One or more required ledger entries have expired/been archived and must be restored before this transaction can succeed.',
    };
  }

  if (rpc.Api.isSimulationError(simRes)) {
    const errRes = simRes as rpc.Api.SimulateTransactionErrorResponse;
    let diagnosis = decodeSorobanError(errRes.error);
    const events = errRes.events ? decodeDiagnosticEvents(errRes.events) : [];
    const failureTrace = buildFailureTrace(events, diagnosis);

    const errorContractId =
      input.contract_id ?? failureTrace?.failing_contract_id;
    if (diagnosis.contract_error_code !== undefined && errorContractId) {
      try {
        const spec = await fetchContractSpecFromNetwork(
          errorContractId,
          network
        );
        const matched = spec.error_codes.find(
          (e) => e.value === diagnosis.contract_error_code
        );
        if (matched) {
          diagnosis = {
            ...diagnosis,
            explanation: `Contract ${errorContractId} returned error #${matched.value}: ${matched.name}${matched.doc ? ` — ${matched.doc}` : ''}`,
          };
        }
      } catch {
        // Keep base diagnosis.
      }
    }

    return {
      status: 'error' as const,
      network,
      error: errRes.error,
      diagnosis,
      ...(failureTrace ? { failure_trace: failureTrace } : {}),
      events,
    };
  }

  const okRes = simRes as rpc.Api.SimulateTransactionSuccessResponse;
  const resources = okRes.transactionData.build().resources;
  const footprint = resources.footprint;
  const minFeeStroops = Number(okRes.minResourceFee || '0');
  const auth = (okRes.result?.auth ?? []).map((a) => decodeSorobanAuthEntry(a));

  let preparedXdr: string | undefined;
  if (tx instanceof Transaction) {
    try {
      preparedXdr = rpc.assembleTransaction(tx, okRes).build().toXDR();
    } catch {
      // Non-Soroban transactions may not assemble; omit prepared_xdr.
    }
  }

  return {
    status: 'success' as const,
    network,
    latest_ledger: okRes.latestLedger,
    min_resource_fee_stroops: okRes.minResourceFee,
    min_resource_fee_xlm: (minFeeStroops / 10_000_000).toFixed(7),
    cost: {
      cpu_instructions: String(resources.instructions),
      read_bytes: resources.diskReadBytes,
      write_bytes: resources.writeBytes,
    },
    ...(okRes.result?.retval
      ? { return_value: decodeScVal(okRes.result.retval) }
      : {}),
    auth,
    footprint: {
      read_only: footprint.readOnly.map((k) => decodeLedgerKey(k)),
      read_write: footprint.readWrite.map((k) => decodeLedgerKey(k)),
    },
    events: okRes.events ? decodeDiagnosticEvents(okRes.events) : [],
    ...(preparedXdr ? { prepared_xdr: preparedXdr } : {}),
  };
}
