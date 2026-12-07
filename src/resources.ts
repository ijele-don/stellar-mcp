import { NetworkNameSchema, type NetworkName } from './config.js';
import { NotFoundError, ValidationError } from './errors.js';
import {
  fetchContractSpec,
  FetchContractSpecInputSchema,
} from './tools/fetch_contract_spec.js';
import { getAccount, GetAccountInputSchema } from './tools/get_account.js';
import { getNetworkStatus } from './tools/get_network_status.js';
import { truncateForContext } from './utils/json.js';

export const LIST_RESOURCES = [
  {
    uri: 'stellar://network/status',
    name: 'Stellar Network Status',
    description:
      'Current Soroban RPC health, latest ledger sequence, protocol version, and write-policy status for the active network.',
    mimeType: 'application/json',
  },
];

export const LIST_RESOURCE_TEMPLATES = [
  {
    uriTemplate: 'soroban://contract/{contract_id}/spec',
    name: 'Soroban Contract Spec',
    description:
      'Decoded ABI/spec (functions, structs, enums, error codes) for a deployed Soroban contract (C...).',
    mimeType: 'application/json',
  },
  {
    uriTemplate: 'stellar://account/{account_id}',
    name: 'Stellar Account',
    description:
      'Account balances, sequence number, thresholds, and signers for a Stellar public key (G...).',
    mimeType: 'application/json',
  },
];

function parseResourceUri(rawUri: string): {
  baseUri: string;
  network?: NetworkName;
} {
  const qIdx = rawUri.indexOf('?');
  if (qIdx === -1) {
    return { baseUri: rawUri };
  }

  const baseUri = rawUri.slice(0, qIdx);
  const params = new URLSearchParams(rawUri.slice(qIdx + 1));
  const netParam = params.get('network');
  if (netParam === null) {
    return { baseUri };
  }

  const parsedNet = NetworkNameSchema.safeParse(netParam);
  if (!parsedNet.success) {
    throw new ValidationError(`Invalid network parameter: ${netParam}`, {
      uri: rawUri,
      network: netParam,
    });
  }

  return { baseUri, network: parsedNet.data };
}

export async function readResource(uri: string): Promise<{
  contents: Array<{ uri: string; mimeType: string; text: string }>;
}> {
  const { baseUri, network } = parseResourceUri(uri);

  if (baseUri === 'stellar://network/status') {
    const data = await getNetworkStatus({ network });
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: truncateForContext(data),
        },
      ],
    };
  }

  const contractMatch = baseUri.match(/^soroban:\/\/contract\/([^/]+)\/spec$/);
  if (contractMatch) {
    const parsed = FetchContractSpecInputSchema.parse({
      contract_id: contractMatch[1],
      network,
    });
    const data = await fetchContractSpec(parsed);
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: truncateForContext(data),
        },
      ],
    };
  }

  const accountMatch = baseUri.match(/^stellar:\/\/account\/([^/]+)$/);
  if (accountMatch) {
    const parsed = GetAccountInputSchema.parse({
      account_id: accountMatch[1],
      network,
    });
    const data = await getAccount(parsed);
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: truncateForContext(data),
        },
      ],
    };
  }

  throw new NotFoundError(`Unknown resource URI: ${uri}`, { uri });
}
