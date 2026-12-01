import { z } from 'zod';

import { NetworkError, NotFoundError } from '../errors.js';
import { getHorizonServer, resolveNetworkConfig } from '../services/networks.js';
import { AccountIdSchema, NetworkOverrideSchema } from './schemas.js';

export const GetAccountInputSchema = z.object({
  account_id: AccountIdSchema,
  asset_code: z.string().optional().describe('Optional filter by asset code (e.g. USDC, XLM)'),
  asset_issuer: AccountIdSchema.optional().describe('Optional filter by asset issuer (G...)'),
  network: NetworkOverrideSchema,
});

export type GetAccountInput = z.infer<typeof GetAccountInputSchema>;

export async function getAccount(
  input: GetAccountInput
): Promise<Record<string, unknown>> {
  const { network } = resolveNetworkConfig(input.network);
  const horizon = getHorizonServer(network);

  try {
    const account = await horizon.loadAccount(input.account_id);

    let balances = account.balances.map((b) => {
      if (b.asset_type === 'native') {
        return {
          asset_type: 'native',
          asset_code: 'XLM',
          balance: b.balance,
          buying_liabilities: b.buying_liabilities,
          selling_liabilities: b.selling_liabilities,
        };
      }
      if (b.asset_type === 'liquidity_pool_shares') {
        return {
          asset_type: b.asset_type,
          liquidity_pool_id: b.liquidity_pool_id,
          balance: b.balance,
        };
      }
      return {
        asset_type: b.asset_type,
        asset_code: b.asset_code,
        asset_issuer: b.asset_issuer,
        balance: b.balance,
        limit: b.limit,
        is_authorized: b.is_authorized,
      };
    });

    if (input.asset_code) {
      const targetCode = input.asset_code.toUpperCase();
      balances = balances.filter(
        (b) => 'asset_code' in b && b.asset_code?.toUpperCase() === targetCode
      );
    }

    if (input.asset_issuer) {
      balances = balances.filter(
        (b) => 'asset_issuer' in b && b.asset_issuer === input.asset_issuer
      );
    }

    return {
      account_id: account.accountId(),
      network,
      sequence: account.sequenceNumber(),
      subentry_count: account.subentry_count,
      thresholds: account.thresholds,
      signers: account.signers.map((s) => ({
        key: s.key,
        weight: s.weight,
        type: s.type,
      })),
      balances,
    };
  } catch (err: unknown) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      throw new NotFoundError(
        `Account ${input.account_id} not found on ${network}`,
        { account_id: input.account_id, network }
      );
    }
    throw new NetworkError(
      `Failed to load account ${input.account_id} on ${network}: ${(err as Error).message}`,
      { account_id: input.account_id, network }
    );
  }
}
