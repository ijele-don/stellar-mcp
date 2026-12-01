import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';

import { NetworkNameSchema } from '../config.js';

export const NetworkOverrideSchema = NetworkNameSchema.optional().describe(
  'Optional network override (mainnet, testnet, futurenet, local, custom). Defaults to STELLAR_NETWORK.'
);

export const AccountIdSchema = z
  .string()
  .refine((v) => StrKey.isValidEd25519PublicKey(v), {
    message: 'Invalid Stellar account public key (expected G... address)',
  })
  .describe('Stellar account public key (G...)');

export const ContractIdSchema = z
  .string()
  .refine((v) => StrKey.isValidContract(v), {
    message: 'Invalid Soroban contract ID (expected C... address)',
  })
  .describe('Soroban contract ID (C...)');

export const TxHashSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/, 'Invalid transaction hash (expected 64-char hex)')
  .describe('64-character hex transaction hash');

export const NETWORK_JSON_PROPERTY = {
  type: 'string',
  enum: ['mainnet', 'testnet', 'futurenet', 'local', 'custom'],
  description:
    'Optional network override (defaults to configured STELLAR_NETWORK).',
} as const;
