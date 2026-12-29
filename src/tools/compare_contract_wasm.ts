import { z } from 'zod';

import { ValidationError } from '../errors.js';
import {
  type BaselineContractSpec,
  diffContractSpecs,
  readLocalContractWasm,
} from '../services/contract-diff.js';
import { fetchContractSpecFromNetwork } from '../services/contract-spec.js';
import { resolveNetworkConfig } from '../services/networks.js';
import { ContractIdSchema, NetworkOverrideSchema } from './schemas.js';

export const CompareContractWasmInputSchema = z
  .object({
    wasm_path: z
      .string()
      .min(1, 'wasm_path cannot be empty')
      .describe('Path to the local compiled Soroban .wasm file'),
    contract_id: ContractIdSchema.optional().describe(
      'Deployed Soroban contract ID (C...) to compare against'
    ),
    baseline_wasm_path: z
      .string()
      .min(1, 'baseline_wasm_path cannot be empty')
      .optional()
      .describe('Optional baseline local .wasm file path for offline comparison'),
    network: NetworkOverrideSchema,
  })
  .refine(
    (data) => Boolean(data.contract_id) !== Boolean(data.baseline_wasm_path),
    {
      message:
        'Provide exactly one of contract_id or baseline_wasm_path to compare against.',
    }
  );

export type CompareContractWasmInput = z.infer<
  typeof CompareContractWasmInputSchema
>;

export async function compareContractWasm(input: CompareContractWasmInput) {
  const local = await readLocalContractWasm(input.wasm_path);

  let baseline: BaselineContractSpec;
  let targetMetadata: Record<string, unknown>;

  if (input.contract_id) {
    const { network } = resolveNetworkConfig(input.network);
    const deployed = await fetchContractSpecFromNetwork(
      input.contract_id,
      network
    );

    if (deployed.is_stellar_asset_contract) {
      throw new ValidationError(
        `Contract ${input.contract_id} on ${network} is a built-in Stellar Asset Contract (SAC) and has no custom WASM to compare against.`,
        { contract_id: input.contract_id, network }
      );
    }

    baseline = {
      label: `deployed contract ${input.contract_id} (${network})`,
      wasm_hash: deployed.wasm_hash,
      wasm_size_bytes: deployed.wasm_size_bytes,
      spec: deployed,
    };
    targetMetadata = {
      target_type: 'deployed_contract',
      contract_id: input.contract_id,
      network,
    };
  } else {
    const baselineArtifact = await readLocalContractWasm(
      input.baseline_wasm_path!
    );
    baseline = {
      label: `baseline WASM (${baselineArtifact.wasm_path})`,
      wasm_hash: baselineArtifact.wasm_hash,
      wasm_size_bytes: baselineArtifact.wasm_size_bytes,
      spec: baselineArtifact.spec,
    };
    targetMetadata = {
      target_type: 'local_wasm',
      baseline_wasm_path: baselineArtifact.wasm_path,
    };
  }

  const diff = diffContractSpecs(local, baseline);

  return {
    wasm_path: local.wasm_path,
    ...targetMetadata,
    ...diff,
  };
}
