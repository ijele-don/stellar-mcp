import { rpc, xdr } from '@stellar/stellar-sdk';
import { z } from 'zod';

import { NetworkError } from '../errors.js';
import { getSorobanServer, resolveNetworkConfig } from '../services/networks.js';
import { convertJsonToScVal, decodeScVal } from '../services/xdr-decoder.js';
import { ContractIdSchema, NetworkOverrideSchema } from './schemas.js';

const TopicSegmentSchema = z.union([
  z.string().min(1),
  z.object({
    value: z.unknown(),
    type: z.string().optional(),
  }),
]);

export const GetContractEventsInputSchema = z.object({
  contract_id: ContractIdSchema,
  start_ledger: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Starting ledger sequence (defaults to max(oldestLedger, latestLedger - 1000))'),
  end_ledger: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Optional exclusive ending ledger sequence'),
  cursor: z
    .string()
    .min(1)
    .optional()
    .describe('Pagination cursor from a previous get_contract_events response'),
  event_type: z
    .enum(['contract', 'system'])
    .default('contract')
    .describe('Event type filter (default: contract)'),
  topics: z
    .array(z.array(TopicSegmentSchema).min(1).max(4))
    .max(5)
    .optional()
    .describe(
      'Optional topic filters: each segment can be "*", "**", base64 ScVal XDR, "type:value" shorthand (e.g. "symbol:transfer", "address:G..."), or { value, type }'
    ),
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

const TYPED_TOPIC_PREFIXES = new Set([
  'symbol',
  'string',
  'address',
  'muxed_address',
  'bool',
  'void',
  'u32',
  'i32',
  'u64',
  'i64',
  'u128',
  'i128',
  'u256',
  'i256',
  'bytes',
  'timepoint',
  'duration',
]);

function encodeTopicSegment(
  segment: z.infer<typeof TopicSegmentSchema>
): string {
  if (typeof segment !== 'string') {
    return convertJsonToScVal(segment.value, segment.type).toXDR('base64');
  }

  if (segment === '*' || segment === '**') {
    return segment;
  }

  const colonIdx = segment.indexOf(':');
  if (colonIdx > 0) {
    const prefix = segment.slice(0, colonIdx).trim();
    if (TYPED_TOPIC_PREFIXES.has(prefix)) {
      const rawVal = segment.slice(colonIdx + 1);
      return convertJsonToScVal(rawVal, prefix).toXDR('base64');
    }
  }

  try {
    xdr.ScVal.fromXDR(segment, 'base64');
    return segment;
  } catch {
    return convertJsonToScVal(segment).toXDR('base64');
  }
}

export async function getContractEvents(input: GetContractEventsInput) {
  const { network } = resolveNetworkConfig(input.network);
  const server = getSorobanServer(network);

  try {
    let startLedger = input.start_ledger;
    if (!input.cursor && startLedger === undefined) {
      const health = await server.getHealth().catch(() => null);
      if (health?.latestLedger) {
        const oldestSeq = health.oldestLedger ?? 1;
        startLedger = Math.max(oldestSeq, health.latestLedger - 1000);
      } else {
        const latest = await server.getLatestLedger();
        startLedger = Math.max(1, latest.sequence - 1000);
      }
    }

    const encodedTopics = input.topics?.map((tuple) =>
      tuple.map((seg) => encodeTopicSegment(seg))
    );

    const filters: rpc.Api.EventFilter[] = [
      {
        type: input.event_type,
        contractIds: [input.contract_id],
        ...(encodedTopics ? { topics: encodedTopics } : {}),
      },
    ];

    const request: rpc.Api.GetEventsRequest = input.cursor
      ? {
          cursor: input.cursor,
          filters,
          limit: input.limit,
        }
      : {
          startLedger: startLedger!,
          ...(input.end_ledger !== undefined ? { endLedger: input.end_ledger } : {}),
          filters,
          limit: input.limit,
        };

    const res = await server.getEvents(request);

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
      ...(startLedger !== undefined ? { start_ledger: startLedger } : {}),
      latest_ledger: res.latestLedger,
      ...(res.cursor ? { cursor: res.cursor } : {}),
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
