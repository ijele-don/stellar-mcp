import { Address, xdr } from '@stellar/stellar-sdk';
import { z } from 'zod';

import { NetworkError, XdrDecodeError } from '../errors.js';
import { getSorobanServer, resolveNetworkConfig } from '../services/networks.js';
import {
  convertJsonToScVal,
  decodeLedgerKey,
  decodeScVal,
} from '../services/xdr-decoder.js';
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
  storage_keys: z
    .array(
      z.object({
        key: z.unknown().describe('Key value (e.g. symbol, string, address, or number)'),
        key_type: z
          .string()
          .optional()
          .describe('Optional ScVal type hint (e.g. symbol, string, address, u32, i128)'),
        durability: z.enum(['persistent', 'temporary']).default('persistent'),
      })
    )
    .max(50, 'Cannot inspect more than 50 storage_keys per call')
    .optional()
    .describe('Optional structured contract storage keys to inspect without crafting raw XDR'),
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
  storage_type: 'instance' | 'persistent' | 'temporary' | 'wasm_code' | 'unknown';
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
      durability: xdr.ContractDataDurability.persistent,
    })
  );

  const keys: xdr.LedgerKey[] = [instanceKey];
  const requestedKeys: Array<{
    key_xdr: string;
    key_summary: unknown;
    storage_type: StorageEntryMetrics['storage_type'];
  }> = [
    {
      key_xdr: instanceKey.toXDR('base64'),
      key_summary: 'scvLedgerKeyContractInstance',
      storage_type: 'instance',
    },
  ];

  for (const rawKey of input.additional_keys ?? []) {
    try {
      const parsedKey = xdr.LedgerKey.fromXDR(rawKey, 'base64');
      keys.push(parsedKey);
      const decoded = decodeLedgerKey(parsedKey);
      let st: StorageEntryMetrics['storage_type'] = 'unknown';
      if (parsedKey.type === 'contractCode') {
        st = 'wasm_code';
      } else if (parsedKey.type === 'contractData') {
        st =
          parsedKey.contractData.key.type === 'scvLedgerKeyContractInstance'
            ? 'instance'
            : parsedKey.contractData.durability.name === 'temporary'
              ? 'temporary'
              : 'persistent';
      }
      requestedKeys.push({
        key_xdr: parsedKey.toXDR('base64'),
        key_summary: decoded.key ?? decoded.wasm_hash ?? decoded.type,
        storage_type: st,
      });
    } catch (err) {
      throw new XdrDecodeError(
        `Invalid LedgerKey XDR in additional_keys: ${(err as Error).message}`
      );
    }
  }

  const contractAddr = new Address(input.contract_id).toScAddress();
  for (const sk of input.storage_keys ?? []) {
    const scKey = convertJsonToScVal(sk.key, sk.key_type);
    const ledgerKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: contractAddr,
        key: scKey,
        durability:
          sk.durability === 'temporary'
            ? xdr.ContractDataDurability.temporary
            : xdr.ContractDataDurability.persistent,
      })
    );
    keys.push(ledgerKey);
    requestedKeys.push({
      key_xdr: ledgerKey.toXDR('base64'),
      key_summary: decodeScVal(scKey),
      storage_type: sk.durability === 'temporary' ? 'temporary' : 'persistent',
    });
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

  const rawEntries = [...(ledgerEntriesRes.entries ?? [])];
  const instanceStorageEntries: Array<{ key: unknown; value: unknown }> = [];
  let wasmHashToFetch: xdr.Hash | undefined;

  for (const item of rawEntries) {
    if (
      item.key.type === 'contractData' &&
      item.key.contractData.key.type === 'scvLedgerKeyContractInstance' &&
      item.val.type === 'contractData' &&
      item.val.contractData.val.type === 'scvContractInstance'
    ) {
      const instance = item.val.contractData.val.instance;
      if (instance.storage) {
        for (const mapEntry of instance.storage) {
          instanceStorageEntries.push({
            key: decodeScVal(mapEntry.key),
            value: decodeScVal(mapEntry.val),
          });
        }
      }
      if (instance.executable.type === 'contractExecutableWasm') {
        wasmHashToFetch = instance.executable.wasmHash;
      }
    }
  }

  if (wasmHashToFetch) {
    const wasmHex = Buffer.from(wasmHashToFetch.value).toString('hex');
    const alreadyPresent = rawEntries.some(
      (e) =>
        e.key.type === 'contractCode' &&
        Buffer.from(e.key.contractCode.hash.value).toString('hex') === wasmHex
    );
    if (!alreadyPresent) {
      const codeKey = xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: wasmHashToFetch })
      );
      keys.push(codeKey);
      try {
        const codeRes = await server.getLedgerEntries(codeKey);
        if (codeRes.entries?.length) {
          rawEntries.push(...codeRes.entries);
        }
      } catch {
        // Non-fatal: keep instance and keyed entries if WASM lookup fails.
      }
    }
  }

  const entries: StorageEntryMetrics[] = [];
  const recommendations: StorageRecommendation[] = [];

  for (const item of rawEntries) {
    const keyXdr = item.key.toXDR('base64');
    const valBytes = item.val.toXDR('raw').length;
    const liveUntil = item.liveUntilLedgerSeq ?? null;
    const lastModified = item.lastModifiedLedgerSeq ?? null;

    let storageType: StorageEntryMetrics['storage_type'] = 'unknown';
    let keySummary: unknown = item.key.type;

    if (item.key.type === 'contractData') {
      const cd = item.key.contractData;
      keySummary = decodeScVal(cd.key);
      if (cd.key.type === 'scvLedgerKeyContractInstance') {
        storageType = 'instance';
      } else {
        storageType =
          cd.durability.name === 'temporary' ? 'temporary' : 'persistent';
      }
    } else if (item.key.type === 'contractCode') {
      storageType = 'wasm_code';
      keySummary = {
        wasm_hash: Buffer.from(item.key.contractCode.hash.value).toString('hex'),
      };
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

    const isOversized =
      storageType !== 'wasm_code' && valBytes > input.size_threshold_bytes;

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
        severity: storageType === 'wasm_code' ? 'high' : 'medium',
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

  const foundKeyXdrs = new Set(entries.map((e) => e.key_xdr));
  const missingKeys = requestedKeys.filter((rk) => !foundKeyXdrs.has(rk.key_xdr));
  for (const mk of missingKeys) {
    recommendations.push({
      severity: mk.storage_type === 'instance' ? 'high' : 'medium',
      category: 'ttl',
      message: `Requested ${mk.storage_type} entry (${mk.key_xdr.slice(0, 16)}...) was not returned by RPC; it either does not exist or has expired/been archived.`,
    });
  }

  return {
    contract_id: input.contract_id,
    network,
    latest_ledger: latestLedgerSeq,
    inspected_keys: keys.length,
    found_entries: entries.length,
    entries,
    ...(missingKeys.length > 0 ? { missing_keys: missingKeys } : {}),
    ...(instanceStorageEntries.length > 0
      ? { instance_storage_entries: instanceStorageEntries }
      : {}),
    recommendations,
  };
}
