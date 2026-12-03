import { z } from 'zod';

import { config } from '../config.js';
import { NetworkError } from '../errors.js';
import { getSorobanServer, resolveNetworkConfig } from '../services/networks.js';
import { NetworkOverrideSchema } from './schemas.js';

export const GetNetworkStatusInputSchema = z.object({
  network: NetworkOverrideSchema,
});

export type GetNetworkStatusInput = z.infer<typeof GetNetworkStatusInputSchema>;

export async function getNetworkStatus(input: GetNetworkStatusInput) {
  const resolved = resolveNetworkConfig(input.network);
  const server = getSorobanServer(resolved.network);

  try {
    const [health, latestLedger, versionInfo] = await Promise.all([
      server.getHealth(),
      server.getLatestLedger(),
      server.getVersionInfo().catch(() => null),
    ]);

    return {
      network: resolved.network,
      network_passphrase: resolved.networkPassphrase,
      horizon_url: resolved.horizonUrl,
      soroban_rpc_url: resolved.sorobanRpcUrl,
      mainnet_writes_allowed: config.allowMainnetWrites,
      health,
      latest_ledger: {
        sequence: latestLedger.sequence,
        protocol_version: latestLedger.protocolVersion,
        id: latestLedger.id,
      },
      ...(versionInfo
        ? {
            rpc_version: {
              version: versionInfo.version,
              protocol_version:
                versionInfo.protocolVersion ?? versionInfo.protocol_version,
              captive_core_version:
                versionInfo.captiveCoreVersion ??
                versionInfo.captive_core_version,
            },
          }
        : {}),
    };
  } catch (err) {
    throw new NetworkError(
      `Failed to query network status on ${resolved.network}: ${(err as Error).message}`,
      { network: resolved.network, soroban_rpc_url: resolved.sorobanRpcUrl }
    );
  }
}
