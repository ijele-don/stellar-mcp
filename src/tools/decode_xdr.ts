import { xdr } from '@stellar/stellar-sdk';
import { z } from 'zod';

import { XdrDecodeError } from '../errors.js';
import {
  decodeDiagnosticEvents,
  decodeLedgerEntryData,
  decodeLedgerKey,
  decodeScVal,
  decodeSorobanAuthEntry,
  decodeTransactionEnvelope,
  decodeTransactionMeta,
  decodeTransactionResult,
} from '../services/xdr-decoder.js';
import { toJsonSafe } from '../utils/json.js';
import { NetworkOverrideSchema } from './schemas.js';

export const XdrTypeSchema = z.enum([
  'TransactionEnvelope',
  'TransactionResult',
  'TransactionMeta',
  'SorobanAuthorizationEntry',
  'ScVal',
  'LedgerKey',
  'LedgerEntryData',
  'DiagnosticEvent',
  'SorobanTransactionData',
]);

export const DecodeXdrInputSchema = z.object({
  xdr: z.string().min(1, 'XDR cannot be empty').describe('Base64-encoded XDR string'),
  type: XdrTypeSchema.describe('XDR structure type to decode'),
  network: NetworkOverrideSchema,
});

export type DecodeXdrInput = z.infer<typeof DecodeXdrInputSchema>;

export async function decodeXdr(input: DecodeXdrInput) {
  switch (input.type) {
    case 'TransactionEnvelope':
      return {
        type: input.type,
        decoded: decodeTransactionEnvelope(input.xdr, input.network),
      };
    case 'TransactionResult':
      return {
        type: input.type,
        decoded: decodeTransactionResult(input.xdr),
      };
    case 'TransactionMeta':
      return {
        type: input.type,
        decoded: decodeTransactionMeta(input.xdr),
      };
    case 'SorobanAuthorizationEntry':
      return {
        type: input.type,
        decoded: decodeSorobanAuthEntry(input.xdr),
      };
    case 'ScVal':
      return {
        type: input.type,
        decoded: decodeScVal(input.xdr),
      };
    case 'LedgerKey':
      return {
        type: input.type,
        decoded: decodeLedgerKey(input.xdr),
      };
    case 'LedgerEntryData':
      return {
        type: input.type,
        decoded: decodeLedgerEntryData(input.xdr),
      };
    case 'DiagnosticEvent':
      return {
        type: input.type,
        decoded: decodeDiagnosticEvents([input.xdr])[0],
      };
    case 'SorobanTransactionData': {
      try {
        const data = xdr.SorobanTransactionData.fromXDR(input.xdr, 'base64');
        const resources = data.resources;
        const footprint = resources.footprint;
        return {
          type: input.type,
          decoded: toJsonSafe({
            resource_fee: data.resourceFee.toString(),
            instructions: resources.instructions,
            read_bytes: resources.diskReadBytes,
            write_bytes: resources.writeBytes,
            footprint: {
              read_only: footprint.readOnly.map((k) => decodeLedgerKey(k)),
              read_write: footprint.readWrite.map((k) => decodeLedgerKey(k)),
            },
          }),
        };
      } catch (err) {
        throw new XdrDecodeError(
          `Failed to decode SorobanTransactionData XDR: ${(err as Error).message}`
        );
      }
    }
  }
}
