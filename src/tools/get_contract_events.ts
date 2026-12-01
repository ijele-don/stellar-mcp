import { z } from 'zod';

import { NetworkError } from '../errors.js';
import { getSorobanServer, resolveNetworkConfig } from '../services/networks.js';
import { decodeScVal } from '../services/xdr-decoder.js';
import { ContractIdSchema, NetworkOverrideSchema } from './schemas.js';

export const GetContractEventsInputSchema = z.object({
  contract_id: ContractIdSchema,
  start_ledger: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Starting ledger sequence (defaults to latestLedger - 1000)'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe('Maximum number of events to return (1–100, default 20)'),
  network: NetworkOverrideSchema,
});

export type GetContractEventsInput = z.infer<
  typeof GetContractEventsInputSchema
>;

export async function getContractEvents(input: GetContractEventsInput) {
  const { network } = resolveNetworkConfig(input.network);
  const server = getSorobanServer(network);

  try {
    const latest = await server.getLatestLedger();
    const startLedger =
      input.start_ledger ?? Math.max(1, latest.sequence - 1000);

    const res = await server.getEvents({
      startLedger,
      filters: [
        {
          type: 'contract',
          contractIds: [input.contract_id],
        },
      ],
      limit: input.limit,
    });

    const events = (res.events ?? []).map((ev) => ({
      id: ev.id,
      type: ev.type,
      ledger: ev.ledger,
      ledger_closed_at: ev.ledgerClosedAt,
      contract_id: ev.contractId?.toString(),
      tx_hash: ev.txHash,
      in_successful_contract_call: ev.inSuccessfulContractCall,
      topics: ev.topic.map((t) => decodeScVal(t)),
      value: decodeScVal(ev.value),
    }));

    return {
      contract_id: input.contract_id,
      network,
      start_ledger: startLedger,
      latest_ledger: res.latestLedger,
      count: events.length,
      events,
    };
  } catch (err) {
    throw new NetworkError(
      `Failed to fetch contract events for ${input.contract_id} on ${network}: ${(err as Error).message}`,
      { contract_id: input.contract_id, network }
    );
  }
}
