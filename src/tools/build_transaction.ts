import {
  Asset,
  BASE_FEE,
  Contract,
  Operation,
  TransactionBuilder,
  nativeToScVal,
} from '@stellar/stellar-sdk';
import { z } from 'zod';

import { NetworkError, ValidationError } from '../errors.js';
import { XdrInspector } from '../services/inspector.js';
import { getHorizonServer, resolveNetworkConfig } from '../services/networks.js';
import {
  AccountIdSchema,
  ContractIdSchema,
  NetworkOverrideSchema,
} from './schemas.js';

const PaymentOpSchema = z.object({
  type: z.literal('payment'),
  destination: AccountIdSchema,
  amount: z.string().regex(/^\d+(\.\d{1,7})?$/, 'Invalid Stellar amount'),
  asset_code: z.string().optional().default('XLM'),
  asset_issuer: AccountIdSchema.optional(),
});

const ChangeTrustOpSchema = z.object({
  type: z.literal('change_trust'),
  asset_code: z.string().min(1).max(12),
  asset_issuer: AccountIdSchema,
  limit: z.string().optional(),
});

const InvokeContractOpSchema = z.object({
  type: z.literal('invoke_contract'),
  contract_id: ContractIdSchema,
  method: z.string().min(1),
  args: z
    .array(
      z.object({
        value: z.unknown(),
        type: z
          .string()
          .optional()
          .describe('Optional ScVal type hint (e.g. address, symbol, string, u32, i128, bool)'),
      })
    )
    .optional()
    .default([]),
});

export const BuildTransactionInputSchema = z.object({
  source_account: AccountIdSchema,
  operations: z
    .array(
      z.discriminatedUnion('type', [
        PaymentOpSchema,
        ChangeTrustOpSchema,
        InvokeContractOpSchema,
      ])
    )
    .min(1, 'At least one operation is required')
    .max(20, 'Maximum 20 operations per transaction'),
  memo: z.string().max(28).optional(),
  fee_stroops: z.string().regex(/^\d+$/).optional(),
  timeout_seconds: z.number().int().min(10).max(3600).default(300),
  network: NetworkOverrideSchema,
});

export type BuildTransactionInput = z.infer<typeof BuildTransactionInputSchema>;

function resolveAsset(code: string, issuer?: string): Asset {
  if (code.toUpperCase() === 'XLM' && !issuer) {
    return Asset.native();
  }
  if (!issuer) {
    throw new ValidationError(
      `asset_issuer is required for non-native asset "${code}"`
    );
  }
  return new Asset(code, issuer);
}

export async function buildTransaction(input: BuildTransactionInput) {
  const { network, networkPassphrase } = resolveNetworkConfig(input.network);
  const horizon = getHorizonServer(network);

  let account;
  try {
    account = await horizon.loadAccount(input.source_account);
  } catch (err) {
    throw new NetworkError(
      `Failed to load source account ${input.source_account} on ${network}: ${(err as Error).message}`,
      { source_account: input.source_account, network }
    );
  }

  const builder = new TransactionBuilder(account, {
    fee: input.fee_stroops ?? BASE_FEE,
    networkPassphrase,
  });

  for (const op of input.operations) {
    if (op.type === 'payment') {
      builder.addOperation(
        Operation.payment({
          destination: op.destination,
          asset: resolveAsset(op.asset_code, op.asset_issuer),
          amount: op.amount,
        })
      );
    } else if (op.type === 'change_trust') {
      builder.addOperation(
        Operation.changeTrust({
          asset: new Asset(op.asset_code, op.asset_issuer),
          ...(op.limit ? { limit: op.limit } : {}),
        })
      );
    } else if (op.type === 'invoke_contract') {
      const contract = new Contract(op.contract_id);
      const scArgs = op.args.map((a) =>
        a.type
          ? nativeToScVal(a.value, { type: a.type as never })
          : nativeToScVal(a.value)
      );
      builder.addOperation(contract.call(op.method, ...scArgs));
    }
  }

  if (input.memo) {
    const { Memo } = await import('@stellar/stellar-sdk');
    builder.addMemo(Memo.text(input.memo));
  }

  builder.setTimeout(input.timeout_seconds);
  const tx = builder.build();
  const unsignedXdr = tx.toXDR();

  return {
    network,
    source_account: input.source_account,
    sequence: tx.sequence,
    fee_stroops: tx.fee,
    unsigned_xdr: unsignedXdr,
    inspection: new XdrInspector(tx).inspect(),
    note: 'Unsigned XDR ready for simulation (simulate_transaction) or external wallet signing.',
  };
}
