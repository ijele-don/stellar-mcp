import {
  Keypair,
  SorobanRpc,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { z } from 'zod';

import { config } from '../config.js';
import { NetworkError, ValidationError, XdrDecodeError } from '../errors.js';
import {
  assertWriteAllowed,
  getHorizonServer,
  getSorobanServer,
  resolveNetworkConfig,
} from '../services/networks.js';
import { NetworkOverrideSchema } from './schemas.js';

export const SubmitTransactionInputSchema = z.object({
  xdr: z
    .string()
    .min(1, 'Transaction XDR cannot be empty')
    .describe('Base64-encoded TransactionEnvelope XDR'),
  sign: z
    .boolean()
    .default(false)
    .describe(
      'Sign in-process using STELLAR_SECRET_KEY (only allowed on non-mainnet unless ALLOW_MAINNET_WRITES=true)'
    ),
  wait_for_result: z
    .boolean()
    .default(true)
    .describe('Poll Soroban RPC until transaction confirms or times out'),
  wait_timeout_ms: z
    .number()
    .int()
    .min(1000)
    .max(60000)
    .default(20000),
  network: NetworkOverrideSchema,
});

export type SubmitTransactionInput = z.infer<typeof SubmitTransactionInputSchema>;

export async function submitTransaction(input: SubmitTransactionInput) {
  const { network, networkPassphrase } = resolveNetworkConfig(input.network);
  assertWriteAllowed(network);

  let tx;
  try {
    tx = TransactionBuilder.fromXDR(input.xdr, networkPassphrase);
  } catch (err) {
    throw new XdrDecodeError(
      `Invalid TransactionEnvelope XDR: ${(err as Error).message}`
    );
  }

  if (input.sign) {
    if (!config.stellarSecretKey) {
      throw new ValidationError(
        'sign=true requires STELLAR_SECRET_KEY to be configured in the environment.'
      );
    }
    const kp = Keypair.fromSecret(config.stellarSecretKey);
    tx.sign(kp);
  }

  const rpc = getSorobanServer(network);

  try {
    const sendRes = await rpc.sendTransaction(tx);

    if (sendRes.status === 'ERROR') {
      return {
        network,
        hash: sendRes.hash,
        status: sendRes.status,
        error_result_xdr: sendRes.errorResult?.toXDR('base64'),
      };
    }

    if (!input.wait_for_result) {
      return {
        network,
        hash: sendRes.hash,
        status: sendRes.status,
      };
    }

    const deadline = Date.now() + input.wait_timeout_ms;
    while (Date.now() < deadline) {
      const txRes = await rpc.getTransaction(sendRes.hash);
      if (txRes.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
        return {
          network,
          hash: sendRes.hash,
          status: txRes.status,
          ledger: txRes.ledger,
          created_at: txRes.createdAt,
        };
      }
      await new Promise((r) => setTimeout(r, 1500));
    }

    return {
      network,
      hash: sendRes.hash,
      status: 'PENDING_TIMEOUT',
      note: 'Transaction submitted but did not finalize within wait_timeout_ms. Check with get_transaction.',
    };
  } catch (rpcErr) {
    // Fallback to Horizon for classic transactions if RPC rejects
    try {
      const horizon = getHorizonServer(network);
      const res = await horizon.submitTransaction(tx);
      return {
        network,
        hash: res.hash,
        status: res.successful ? 'SUCCESS' : 'FAILED',
        ledger: res.ledger,
      };
    } catch (horizonErr) {
      throw new NetworkError(
        `Transaction submission failed on ${network}: ${(rpcErr as Error).message} / ${(horizonErr as Error).message}`,
        { network }
      );
    }
  }
}
