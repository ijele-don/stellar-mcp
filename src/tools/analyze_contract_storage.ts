import { Address, xdr } from '@stellar/stellar-sdk';
import { z } from 'zod';

import { NetworkError, XdrDecodeError } from '../errors.js';
import { getSorobanServer, resolveNetworkConfig } from '../services/networks.js';
import { decodeScVal } from '../services/xdr-decoder.js';
import { ContractIdSchema, NetworkOverrideSchema } from './schemas.js';

const DEFAULT_SIZE_THRESHOLD_BYTES = 1_024;
const LEDGERS_PER_DAY = 17_280; // ~5s ledger close time
const EXPIRING_SOON_DAYS = 7;

export const AnalyzeContractStorageInputSchema = z.object({
  contract_id: ContractIdSchema,
  additional_keys: z
    .array(z.string().min(1))
    .max(50, 'Cannot inspect more than 50 additional keys per call')
    .optional()
    .describe('Optional base64-encoded XDR LedgerKey strings to inspect alongside instance storage'),
  size_threshold_bytes: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_SIZE_THRESHOLD_BYTES)
    .describe('Entries larger than this byte size are flagged as oversized (default: 1024)'),
  network: NetworkOverrideSchema,
});

export type AnalyzeContractStorageInput = z.infer<
  typeof AnalyzeContractStorageInputSchema
>;

export interface StorageEntryMetrics {
  key_xdr: string;
  key_summary: unknown;
  storage_type: 'instance' | 'persistent' | 'temporary' | 'unknown';
  value_size_bytes: number;
  is_oversized: boolean;
  live_until_ledger: number | null;
  last_modified_ledger: number | null;
  ttl_remaining_ledgers: number | null;
  ttl_remaining_days: number | null;
  ttl_status: 'healthy' | 'expiring_soon' | 'expired' | 'unknown';
}

export interface StorageRecommendation {
  severity: 'high' | 'medium' | 'low';
  category: 'ttl' | 'size' | 'architecture';
  message: string;
}

export async function analyzeContractStorage(
  input: AnalyzeContractStorageInput
) {
  const { network } = resolveNetworkConfig(input.network);
  const server = getSorobanServer(network);

  const instanceKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(input.contract_id).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    })
  );

  const keys: xdr.LedgerKey[] = [instanceKey];
  for (const rawKey of input.additional_keys ?? []) {
    try {
      keys.push(xdr.LedgerKey.fromXDR(rawKey, 'base64'));
    } catch (err) {
      throw new XdrDecodeError(
        `Invalid LedgerKey XDR in additional_keys: ${(err as Error).message}`
      );
    }
  }

  let latestLedgerSeq: number;
  let ledgerEntriesRes: Awaited<ReturnType<typeof server.getLedgerEntries>>;

  try {
    const [latest, entriesRes] = await Promise.all([
      server.getLatestLedger(),
      server.getLedgerEntries(...keys),
    ]);
    latestLedgerSeq = latest.sequence;
    ledgerEntriesRes = entriesRes;
  } catch (err) {
    throw new NetworkError(
      `Failed to query contract storage on ${network}: ${(err as Error).message}`,
      { contract_id: input.contract_id, network }
    );
  }

  const entries: StorageEntryMetrics[] = [];
  const recommendations: StorageRecommendation[] = [];

  for (const item of ledgerEntriesRes.entries ?? []) {
    const keyXdr = item.key.toXDR('base64');
    const valBytes = item.val.toXDR('raw').length;
    const liveUntil = item.liveUntilLedgerSeq ?? null;
    const lastModified = item.lastModifiedLedgerSeq ?? null;

    let storageType: StorageEntryMetrics['storage_type'] = 'unknown';
    let keySummary: unknown = item.key.switch().name;

    if (item.key.switch().name === 'contractData') {
      const cd = item.key.contractData();
      keySummary = decodeScVal(cd.key());
      if (cd.key().switch().name === 'scvLedgerKeyContractInstance') {
        storageType = 'instance';
      } else {
        storageType =
          cd.durability().name === 'temporary' ? 'temporary' : 'persistent';
      }
    }

    const ttlRemaining =
      liveUntil !== null ? Math.max(0, liveUntil - latestLedgerSeq) : null;
    const ttlDays =
      ttlRemaining !== null
        ? Number((ttlRemaining / LEDGERS_PER_DAY).toFixed(2))
        : null;

    let ttlStatus: StorageEntryMetrics['ttl_status'] = 'unknown';
    if (ttlRemaining !== null && ttlDays !== null) {
      if (ttlRemaining === 0) ttlStatus = 'expired';
      else if (ttlDays < EXPIRING_SOON_DAYS) ttlStatus = 'expiring_soon';
      else ttlStatus = 'healthy';
    }

    const isOversized = valBytes > input.size_threshold_bytes;

    entries.push({
      key_xdr: keyXdr,
      key_summary: keySummary,
      storage_type: storageType,
      value_size_bytes: valBytes,
      is_oversized: isOversized,
      live_until_ledger: liveUntil,
      last_modified_ledger: lastModified,
      ttl_remaining_ledgers: ttlRemaining,
      ttl_remaining_days: ttlDays,
      ttl_status: ttlStatus,
    });

    if (ttlStatus === 'expired') {
      recommendations.push({
        severity: 'high',
        category: 'ttl',
        message: `${storageType} entry (${keyXdr.slice(0, 16)}...) is expired/archived at ledger ${liveUntil}. Restore it before invoking dependent functions.`,
      });
    } else if (ttlStatus === 'expiring_soon') {
      recommendations.push({
        severity: 'medium',
        category: 'ttl',
        message: `${storageType} entry (${keyXdr.slice(0, 16)}...) expires in ~${ttlDays} days (${ttlRemaining} ledgers). Consider extending its TTL.`,
      });
    }

    if (isOversized) {
      recommendations.push({
        severity: storageType === 'instance' ? 'high' : 'medium',
        category: 'size',
        message: `${storageType} entry is ${valBytes} bytes (threshold: ${input.size_threshold_bytes}). ${
          storageType === 'instance'
            ? 'Instance storage is loaded on every contract invocation — move large maps/lists to individual persistent keys.'
            : 'Consider splitting large payloads into smaller keyed entries.'
        }`,
      });
    }
  }

  return {
    contract_id: input.contract_id,
    network,
    latest_ledger: latestLedgerSeq,
    inspected_keys: keys.length,
    found_entries: entries.length,
    entries,
    recommendations,
  };
}
