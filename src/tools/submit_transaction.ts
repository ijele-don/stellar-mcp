import {
  Address,
  Keypair,
  Transaction,
  TransactionBuilder,
  authorizeEntry,
  rpc,
} from '@stellar/stellar-sdk';
import { z } from 'zod';

import { config } from '../config.js';
import { NetworkError, ValidationError, XdrDecodeError } from '../errors.js';
import { XdrInspector } from '../services/inspector.js';
import {
  assertWriteAllowed,
  getHorizonServer,
  getSorobanServer,
  resolveNetworkConfig,
} from '../services/networks.js';
import {
  decodeDiagnosticEvents,
  decodeSorobanError,
  decodeTransactionMeta,
  decodeTransactionResult,
} from '../services/xdr-decoder.js';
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
  auto_prepare: z
    .boolean()
    .default(false)
    .describe('Simulate and assemble Soroban resources/auth before signing and submitting'),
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

async function signMatchingAuthEntries(
  tx: Transaction,
  kp: Keypair,
  networkPassphrase: string,
  server: rpc.Server,
  simLatestLedger?: number
): Promise<void> {
  const signerPub = kp.publicKey();
  const pending: Array<{
    auth: NonNullable<Extract<(typeof tx.operations)[number], { type: 'invokeHostFunction' }>['auth']>;
    index: number;
  }> = [];

  for (const op of tx.operations) {
    if (op.type !== 'invokeHostFunction' || !op.auth?.length) {
      continue;
    }
    for (let i = 0; i < op.auth.length; i += 1) {
      const entry = op.auth[i];
      if (entry.credentials.type !== 'sorobanCredentialsAddress') {
        continue;
      }
      const addrCreds = entry.credentials.address;
      if (addrCreds.signature.type !== 'scvVoid') {
        continue;
      }
      try {
        const addrStr = Address.fromScAddress(addrCreds.address).toString();
        if (addrStr === signerPub) {
          pending.push({ auth: op.auth, index: i });
        }
      } catch {
        // Skip non-standard address credentials.
      }
    }
  }

  if (pending.length === 0) {
    return;
  }

  const latestSeq = simLatestLedger ?? (await server.getLatestLedger()).sequence;
  const validUntilLedgerSeq = latestSeq + 100;

  for (const item of pending) {
    item.auth[item.index] = await authorizeEntry(
      item.auth[item.index],
      kp,
      validUntilLedgerSeq,
      networkPassphrase
    );
  }
}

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

  const server = getSorobanServer(network);
  let simLatestLedger: number | undefined;

  if (input.auto_prepare && tx instanceof Transaction) {
    let simRes: rpc.Api.SimulateTransactionResponse;
    try {
      simRes = await server.simulateTransaction(tx);
    } catch (err) {
      throw new NetworkError(
        `Soroban RPC auto_prepare failed on ${network}: ${(err as Error).message}`,
        { network }
      );
    }

    if (rpc.Api.isSimulationRestore(simRes)) {
      const restoreRes = simRes as rpc.Api.SimulateTransactionRestoreResponse;
      return {
        network,
        status: 'restore_needed' as const,
        inspection: new XdrInspector(tx).inspect(),
        min_resource_fee_stroops: restoreRes.minResourceFee,
        restore_preamble: {
          min_resource_fee: restoreRes.restorePreamble.minResourceFee,
          transaction_data_xdr: restoreRes.restorePreamble.transactionData
            .build()
            .toXDR('base64'),
        },
        explanation:
          'One or more required ledger entries have expired/been archived and must be restored before this transaction can be submitted.',
      };
    }

    if (rpc.Api.isSimulationError(simRes)) {
      const errRes = simRes as rpc.Api.SimulateTransactionErrorResponse;
      return {
        network,
        status: 'simulation_error' as const,
        inspection: new XdrInspector(tx).inspect(),
        error: errRes.error,
        diagnosis: decodeSorobanError(errRes.error),
        events: errRes.events ? decodeDiagnosticEvents(errRes.events) : [],
      };
    }

    const okRes = simRes as rpc.Api.SimulateTransactionSuccessResponse;
    simLatestLedger = okRes.latestLedger;
    tx = rpc.assembleTransaction(tx, okRes).build();
  }

  const inspection = new XdrInspector(tx).inspect();

  if (input.sign) {
    if (!config.stellarSecretKey) {
      throw new ValidationError(
        'sign=true requires STELLAR_SECRET_KEY to be configured in the environment.'
      );
    }
    const kp = Keypair.fromSecret(config.stellarSecretKey);
    if (tx instanceof Transaction) {
      await signMatchingAuthEntries(
        tx,
        kp,
        networkPassphrase,
        server,
        simLatestLedger
      );
    }
    tx.sign(kp);
  }

  let sendRes: rpc.Api.SendTransactionResponse;
  try {
    sendRes = await server.sendTransaction(tx);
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
        inspection,
      };
    } catch (horizonErr) {
      throw new NetworkError(
        `Transaction submission failed on ${network}: ${(rpcErr as Error).message} / ${(horizonErr as Error).message}`,
        { network }
      );
    }
  }

  if (sendRes.status === 'ERROR') {
    const errorResultXdr = sendRes.errorResult?.toXDR('base64');
    return {
      network,
      hash: sendRes.hash,
      status: sendRes.status,
      inspection,
      ...(errorResultXdr ? { error_result_xdr: errorResultXdr } : {}),
      ...(sendRes.errorResult
        ? { decoded_error: decodeTransactionResult(sendRes.errorResult) }
        : {}),
    };
  }

  if (sendRes.status === 'TRY_AGAIN_LATER') {
    return {
      network,
      hash: sendRes.hash,
      status: sendRes.status,
      inspection,
      note: 'RPC temporarily rejected transaction; retry later.',
    };
  }

  if (!input.wait_for_result) {
    return {
      network,
      hash: sendRes.hash,
      status: sendRes.status,
      inspection,
    };
  }

  const deadline = Date.now() + input.wait_timeout_ms;
  while (Date.now() < deadline) {
    try {
      const txRes = await server.getTransaction(sendRes.hash);
      if (txRes.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
        const decodedResult = txRes.resultXdr
          ? decodeTransactionResult(txRes.resultXdr)
          : undefined;
        const decodedMeta = txRes.resultMetaXdr
          ? decodeTransactionMeta(txRes.resultMetaXdr)
          : undefined;

        return {
          network,
          hash: sendRes.hash,
          status: txRes.status,
          ledger: txRes.ledger,
          created_at: txRes.createdAt,
          inspection,
          ...(decodedResult ? { result: decodedResult } : {}),
          ...(decodedMeta && decodedMeta.diagnostic_events.length > 0
            ? { diagnostic_events: decodedMeta.diagnostic_events }
            : {}),
        };
      }
    } catch {
      // Transient polling error — do not re-submit; retry until deadline.
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  return {
    network,
    hash: sendRes.hash,
    status: 'PENDING_TIMEOUT',
    inspection,
    note: 'Transaction submitted but did not finalize within wait_timeout_ms. Check with get_transaction.',
  };
}
