import { rpc } from '@stellar/stellar-sdk';
import { z } from 'zod';

import { NetworkError, NotFoundError } from '../errors.js';
import {
  getHorizonServer,
  getSorobanServer,
  resolveNetworkConfig,
} from '../services/networks.js';
import {
  decodeDiagnosticEvents,
  decodeScVal,
  decodeSorobanError,
  decodeTransactionEnvelope,
  decodeTransactionMeta,
  decodeTransactionResult,
} from '../services/xdr-decoder.js';
import { NetworkOverrideSchema, TxHashSchema } from './schemas.js';

export const GetTransactionInputSchema = z.object({
  tx_hash: TxHashSchema,
  network: NetworkOverrideSchema,
});

export type GetTransactionInput = z.infer<typeof GetTransactionInputSchema>;

export async function getTransaction(input: GetTransactionInput) {
  const { network } = resolveNetworkConfig(input.network);
  const server = getSorobanServer(network);

  try {
    const res = await server.getTransaction(input.tx_hash);

    if (res.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
      const envelopeXdr =
        typeof res.envelopeXdr === 'string'
          ? res.envelopeXdr
          : res.envelopeXdr?.toXDR('base64');

      const decodedEnvelope = envelopeXdr
        ? decodeTransactionEnvelope(envelopeXdr, network)
        : undefined;

      const decodedResult = res.resultXdr
        ? decodeTransactionResult(res.resultXdr)
        : undefined;

      const decodedMeta = res.resultMetaXdr
        ? decodeTransactionMeta(res.resultMetaXdr)
        : undefined;

      const returnValue =
        res.status === rpc.Api.GetTransactionStatus.SUCCESS && res.returnValue
          ? decodeScVal(res.returnValue)
          : decodedMeta?.return_value;

      const rpcDiagEvents =
        res.diagnosticEventsXdr && res.diagnosticEventsXdr.length > 0
          ? decodeDiagnosticEvents(res.diagnosticEventsXdr)
          : [];
      const diagnosticEvents =
        rpcDiagEvents.length > 0
          ? rpcDiagEvents
          : decodedMeta?.diagnostic_events ?? [];

      let diagnosis;
      if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
        const serializedEvents = JSON.stringify(diagnosticEvents);
        if (/Error\(\s*[A-Za-z0-9_]+\s*,/.test(serializedEvents)) {
          diagnosis = decodeSorobanError(serializedEvents);
        }
      }

      return {
        tx_hash: input.tx_hash,
        network,
        source: 'soroban_rpc',
        status: res.status,
        ledger: res.ledger,
        created_at: res.createdAt,
        ...(decodedResult ? { result: decodedResult } : {}),
        ...(returnValue !== undefined ? { return_value: returnValue } : {}),
        ...(diagnosticEvents.length > 0
          ? { diagnostic_events: diagnosticEvents }
          : {}),
        ...(diagnosis ? { diagnosis } : {}),
        ...(decodedEnvelope ? { envelope: decodedEnvelope } : {}),
      };
    }

    // Fallback to Horizon for older/classic transactions outside Soroban RPC retention
    const horizon = getHorizonServer(network);
    const tx = await horizon.transactions().transaction(input.tx_hash).call();
    const decodedResult = tx.result_xdr
      ? decodeTransactionResult(tx.result_xdr)
      : undefined;

    return {
      tx_hash: input.tx_hash,
      network,
      source: 'horizon',
      status: tx.successful ? 'SUCCESS' : 'FAILED',
      ledger: tx.ledger_attr,
      created_at: tx.created_at,
      fee_charged: tx.fee_charged,
      operation_count: tx.operation_count,
      ...(decodedResult ? { result: decodedResult } : {}),
      envelope: decodeTransactionEnvelope(tx.envelope_xdr, network),
    };
  } catch (err: unknown) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      throw new NotFoundError(
        `Transaction ${input.tx_hash} not found on ${network}`,
        { tx_hash: input.tx_hash, network }
      );
    }
    throw new NetworkError(
      `Failed to fetch transaction ${input.tx_hash} on ${network}: ${(err as Error).message}`,
      { tx_hash: input.tx_hash, network }
    );
  }
}
