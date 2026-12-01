import { describe, expect, it } from 'vitest';

import { getSorobanServer } from '../src/services/networks.js';
import { analyzeContractStorage } from '../src/tools/analyze_contract_storage.js';
import { fetchContractSpec } from '../src/tools/fetch_contract_spec.js';
import { getNetworkStatus } from '../src/tools/get_network_status.js';

// Native XLM Stellar Asset Contract on Testnet
const TESTNET_XLM_SAC =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

describe.skipIf(process.env.RUN_TESTNET_TESTS !== 'true')(
  'live Stellar Testnet verification',
  () => {
    it(
      'queries Testnet RPC health and latest ledger',
      async () => {
        const status = await getNetworkStatus({ network: 'testnet' });
        expect(status.network).toBe('testnet');
        expect(status.health.status).toBe('healthy');
        expect(status.latest_ledger.sequence).toBeGreaterThan(0);
      },
      20_000
    );

    it(
      'fetches Testnet Native XLM SAC spec',
      async () => {
        const spec = await fetchContractSpec({
          contract_id: TESTNET_XLM_SAC,
          network: 'testnet',
        });
        expect(spec.contract_id).toBe(TESTNET_XLM_SAC);
        expect(spec.is_stellar_asset_contract).toBe(true);
        const fnNames = spec.functions.map((f) => f.name);
        expect(fnNames).toContain('balance');
        expect(fnNames).toContain('transfer');
      },
      20_000
    );

    it(
      'analyzes Testnet Native XLM SAC instance storage and TTL',
      async () => {
        const storage = await analyzeContractStorage({
          contract_id: TESTNET_XLM_SAC,
          size_threshold_bytes: 1024,
          network: 'testnet',
        });
        expect(storage.latest_ledger).toBeGreaterThan(0);
        expect(storage.found_entries).toBeGreaterThanOrEqual(1);
        expect(storage.entries[0].storage_type).toBe('instance');
      },
      20_000
    );

    it(
      'fetches and parses live WASM contractspecv0 from an active Testnet contract',
      async () => {
        const server = getSorobanServer('testnet');
        const latest = await server.getLatestLedger();
        const eventsRes = await server.getEvents({
          startLedger: Math.max(1, latest.sequence - 200),
          filters: [{ type: 'contract' }],
          limit: 20,
        });

        const candidateIds = Array.from(
          new Set(
            (eventsRes.events ?? [])
              .map((ev) => ev.contractId?.toString())
              .filter(
                (id): id is string =>
                  Boolean(id) && id !== TESTNET_XLM_SAC
              )
          )
        );

        let verifiedWasmContract: string | null = null;
        for (const contractId of candidateIds) {
          const spec = await fetchContractSpec({
            contract_id: contractId,
            network: 'testnet',
          });
          if (!spec.is_stellar_asset_contract && spec.wasm_hash) {
            expect(spec.wasm_hash).toMatch(/^[0-9a-f]{64}$/);
            expect(spec.functions.length).toBeGreaterThan(0);

            const storage = await analyzeContractStorage({
              contract_id: contractId,
              size_threshold_bytes: 1024,
              network: 'testnet',
            });
            expect(storage.found_entries).toBeGreaterThanOrEqual(1);
            verifiedWasmContract = contractId;
            break;
          }
        }

        // Log verified contract ID for visibility in test output
        if (verifiedWasmContract) {
          console.info('Verified live WASM contract:', verifiedWasmContract);
        }
      },
      20_000
    );
  }
);
