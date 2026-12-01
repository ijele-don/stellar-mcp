import { SorobanRpc } from '@stellar/stellar-sdk';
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
  decodeTransactionEnvelope,
} from '../services/xdr-decoder.js';
import { NetworkOverrideSchema, TxHashSchema } from './schemas.js';

export const GetTransactionInputSchema = z.object({
  tx_hash: TxHashSchema,
  network: NetworkOverrideSchema,
});

export type GetTransactionInput = z.infer<typeof GetTransactionInputSchema>;

export async function getTransaction(input: GetTransactionInput) {
  const { network } = resolveNetworkConfig(input.network);
  const rpc = getSorobanServer(network);

  try {
    const res = await rpc.getTransaction(input.tx_hash);

    if (res.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      const anyRes = res as unknown as Record<string, unknown>;
      const envelopeXdr =
        typeof res.envelopeXdr === 'string'
          ? res.envelopeXdr
          : res.envelopeXdr?.toXDR('base64');

      const decodedEnvelope = envelopeXdr
        ? decodeTransactionEnvelope(envelopeXdr, network)
        : undefined;

      const returnValue =
        res.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS && res.returnValue
          ? decodeScVal(res.returnValue)
          : undefined;

      const rawEvents = Array.isArray(anyRes.diagnosticEventsXdr)
        ? (anyRes.diagnosticEventsXdr as Array<string>)
        : [];

      return {
        tx_hash: input.tx_hash,
        network,
        source: 'soroban_rpc',
        status: res.status,
        ledger: res.ledger,
        created_at: res.createdAt,
        ...(returnValue !== undefined ? { return_value: returnValue } : {}),
        ...(rawEvents.length > 0
          ? { diagnostic_events: decodeDiagnosticEvents(rawEvents) }
          : {}),
        ...(decodedEnvelope ? { envelope: decodedEnvelope } : {}),
      };
    }

    // Fallback to Horizon for older/classic transactions outside Soroban RPC retention
    const horizon = getHorizonServer(network);
    const tx = await horizon.transactions().transaction(input.tx_hash).call();

    return {
      tx_hash: input.tx_hash,
      network,
      source: 'horizon',
      status: tx.successful ? 'SUCCESS' : 'FAILED',
      ledger: tx.ledger_attr,
      created_at: tx.created_at,
      fee_charged: tx.fee_charged,
      operation_count: tx.operation_count,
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
