import { z } from 'zod';

import { fetchContractSpecFromNetwork } from '../services/contract-spec.js';
import { ContractIdSchema, NetworkOverrideSchema } from './schemas.js';

export const FetchContractSpecInputSchema = z.object({
  contract_id: ContractIdSchema,
  network: NetworkOverrideSchema,
});

export type FetchContractSpecInput = z.infer<typeof FetchContractSpecInputSchema>;

export async function fetchContractSpec(input: FetchContractSpecInput) {
  return fetchContractSpecFromNetwork(input.contract_id, input.network);
}
