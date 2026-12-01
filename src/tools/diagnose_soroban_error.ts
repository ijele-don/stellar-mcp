import { z } from 'zod';

import { fetchContractSpecFromNetwork } from '../services/contract-spec.js';
import { decodeSorobanError } from '../services/xdr-decoder.js';
import { ContractIdSchema, NetworkOverrideSchema } from './schemas.js';

export const DiagnoseSorobanErrorInputSchema = z.object({
  error_message: z
    .string()
    .min(1, 'error_message cannot be empty')
    .describe('Raw Soroban error string (e.g. "HostError: Error(Contract, #4)" or "Error(Storage, MissingValue)")'),
  contract_id: ContractIdSchema.optional(),
  network: NetworkOverrideSchema,
});

export type DiagnoseSorobanErrorInput = z.infer<
  typeof DiagnoseSorobanErrorInputSchema
>;

export async function diagnoseSorobanError(input: DiagnoseSorobanErrorInput) {
  const diagnosis = decodeSorobanError(input.error_message);

  if (
    diagnosis.contract_error_code !== undefined &&
    input.contract_id
  ) {
    try {
      const spec = await fetchContractSpecFromNetwork(
        input.contract_id,
        input.network
      );
      const matched = spec.error_codes.find(
        (e) => e.value === diagnosis.contract_error_code
      );
      if (matched) {
        return {
          ...diagnosis,
          contract_id: input.contract_id,
          contract_error: matched,
          explanation: `Contract ${input.contract_id} returned error #${matched.value}: ${matched.name}${matched.doc ? ` — ${matched.doc}` : ''}`,
        };
      }
    } catch {
      // Return base diagnosis if spec lookup fails.
    }
  }

  return diagnosis;
}
