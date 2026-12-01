import { z } from 'zod';

import { decodeTransactionEnvelope } from '../services/xdr-decoder.js';
import { NetworkOverrideSchema } from './schemas.js';

export const InspectXdrInputSchema = z.object({
  xdr: z.string().min(1, 'Transaction XDR cannot be empty').describe('Base64-encoded TransactionEnvelope XDR'),
  network: NetworkOverrideSchema,
});

export type InspectXdrInput = z.infer<typeof InspectXdrInputSchema>;

export async function inspectXdr(input: InspectXdrInput) {
  return decodeTransactionEnvelope(input.xdr, input.network);
}
