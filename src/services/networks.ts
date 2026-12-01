import { Horizon, Networks, SorobanRpc } from '@stellar/stellar-sdk';

import { config, type NetworkName } from '../config.js';
import { SafetyPolicyError, ValidationError } from '../errors.js';

export interface ResolvedNetwork {
  network: NetworkName;
  horizonUrl: string;
  sorobanRpcUrl: string;
  networkPassphrase: string;
}

const NETWORK_PRESETS: Record<
  Exclude<NetworkName, 'custom'>,
  Omit<ResolvedNetwork, 'network'>
> = {
  mainnet: {
    horizonUrl: 'https://horizon.stellar.org',
    sorobanRpcUrl: 'https://soroban-rpc.stellar.org',
    networkPassphrase: Networks.PUBLIC,
  },
  testnet: {
    horizonUrl: 'https://horizon-testnet.stellar.org',
    sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
    networkPassphrase: Networks.TESTNET,
  },
  futurenet: {
    horizonUrl: 'https://horizon-futurenet.stellar.org',
    sorobanRpcUrl: 'https://rpc-futurenet.stellar.org',
    networkPassphrase: Networks.FUTURENET,
  },
  local: {
    horizonUrl: 'http://localhost:8000',
    sorobanRpcUrl: 'http://localhost:8000/soroban/rpc',
    networkPassphrase: Networks.STANDALONE,
  },
};

export function resolveNetworkConfig(network?: NetworkName): ResolvedNetwork {
  const net = network ?? config.stellarNetwork;

  if (net === 'custom') {
    if (!config.horizonUrl && !config.sorobanRpcUrl) {
      throw new ValidationError(
        'HORIZON_URL or SOROBAN_RPC_URL must be configured when network is "custom"'
      );
    }
    return {
      network: 'custom',
      horizonUrl: config.horizonUrl ?? 'http://localhost:8000',
      sorobanRpcUrl: config.sorobanRpcUrl ?? 'http://localhost:8000/soroban/rpc',
      networkPassphrase: config.networkPassphrase ?? Networks.STANDALONE,
    };
  }

  const preset = NETWORK_PRESETS[net];
  return {
    network: net,
    horizonUrl:
      net === config.stellarNetwork && config.horizonUrl
        ? config.horizonUrl
        : preset.horizonUrl,
    sorobanRpcUrl:
      net === config.stellarNetwork && config.sorobanRpcUrl
        ? config.sorobanRpcUrl
        : preset.sorobanRpcUrl,
    networkPassphrase:
      net === config.stellarNetwork && config.networkPassphrase
        ? config.networkPassphrase
        : preset.networkPassphrase,
  };
}

const horizonCache = new Map<string, Horizon.Server>();
const sorobanCache = new Map<string, SorobanRpc.Server>();

export function getHorizonServer(network?: NetworkName): Horizon.Server {
  const resolved = resolveNetworkConfig(network);
  let server = horizonCache.get(resolved.horizonUrl);
  if (!server) {
    server = new Horizon.Server(resolved.horizonUrl, {
      allowHttp: resolved.horizonUrl.startsWith('http://'),
    });
    horizonCache.set(resolved.horizonUrl, server);
  }
  return server;
}

export function getSorobanServer(network?: NetworkName): SorobanRpc.Server {
  const resolved = resolveNetworkConfig(network);
  let server = sorobanCache.get(resolved.sorobanRpcUrl);
  if (!server) {
    server = new SorobanRpc.Server(resolved.sorobanRpcUrl, {
      allowHttp: resolved.sorobanRpcUrl.startsWith('http://'),
    });
    sorobanCache.set(resolved.sorobanRpcUrl, server);
  }
  return server;
}

export function _resetServerCaches(): void {
  horizonCache.clear();
  sorobanCache.clear();
}

/**
 * Enforces the safety policy: mainnet is strictly read-only + simulate-only
 * unless ALLOW_MAINNET_WRITES=true is explicitly configured.
 */
export function assertWriteAllowed(
  network?: NetworkName,
  allowMainnetWrites: boolean = config.allowMainnetWrites
): void {
  const net = network ?? config.stellarNetwork;
  if (net === 'mainnet' && !allowMainnetWrites) {
    throw new SafetyPolicyError(
      'Mainnet write operations are blocked by default. Mainnet is read-only and simulate-only unless ALLOW_MAINNET_WRITES=true is explicitly set.',
      { network: net, allowMainnetWrites }
    );
  }
}
