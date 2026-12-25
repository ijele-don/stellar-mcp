import {
  Asset,
  BASE_FEE,
  Contract,
  Memo,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { z } from 'zod';

import { config } from '../config.js';
import { NetworkError, ValidationError, XdrDecodeError } from '../errors.js';
import {
  type ContractSpecResult,
  fetchContractSpecFromNetwork,
} from '../services/contract-spec.js';
import { XdrInspector } from '../services/inspector.js';
import {
  getHorizonServer,
  getSorobanServer,
  resolveNetworkConfig,
} from '../services/networks.js';
import {
  convertJsonToScVal,
  convertJsonToScValWithSpec,
  decodeSorobanError,
} from '../services/xdr-decoder.js';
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
    .array(z.unknown())
    .optional()
    .default([])
    .describe(
      'Arguments as plain JSON values (auto-typed via contractspecv0 ABI) or { value, type? } objects'
    ),
  resolve_spec: z
    .boolean()
    .optional()
    .describe(
      'Validate method & argument types against deployed contractspecv0 ABI (auto-enabled when any arg omits type)'
    ),
});

const RestoreFootprintOpSchema = z.object({
  type: z.literal('restore_footprint'),
  soroban_data_xdr: z
    .string()
    .min(1)
    .optional()
    .describe('Optional base64 SorobanTransactionData XDR (e.g. from simulate_transaction restore_preamble)'),
  ledger_keys: z
    .array(z.string().min(1))
    .optional()
    .describe('Optional base64 LedgerKey XDRs to restore (placed in readWrite footprint)'),
});

const ExtendFootprintTtlOpSchema = z.object({
  type: z.literal('extend_footprint_ttl'),
  extend_to: z
    .number()
    .int()
    .positive()
    .describe('Target ledger sequence delta / ledgers to extend TTL to'),
  ledger_keys: z
    .array(z.string().min(1))
    .min(1, 'At least one LedgerKey XDR is required for extend_footprint_ttl')
    .describe('Base64 LedgerKey XDRs whose TTL should be extended (placed in readOnly footprint)'),
});

export const BuildTransactionInputSchema = z.object({
  source_account: AccountIdSchema,
  operations: z
    .array(
      z.discriminatedUnion('type', [
        PaymentOpSchema,
        ChangeTrustOpSchema,
        InvokeContractOpSchema,
        RestoreFootprintOpSchema,
        ExtendFootprintTtlOpSchema,
      ])
    )
    .min(1, 'At least one operation is required')
    .max(20, 'Maximum 20 operations per transaction'),
  memo: z
    .string()
    .refine((v) => Buffer.byteLength(v, 'utf8') <= 28, {
      message: 'Text memo cannot exceed 28 UTF-8 bytes',
    })
    .optional(),
  fee_stroops: z.string().regex(/^\d+$/).optional(),
  timeout_seconds: z.number().int().min(10).max(3600).default(300),
  auto_prepare: z
    .boolean()
    .default(false)
    .describe('Automatically simulate & assemble Soroban footprint, resource limits, and auth entries'),
  network: NetworkOverrideSchema,
});

export type BuildTransactionInput = z.infer<typeof BuildTransactionInputSchema>;

function extractTypedArg(raw: unknown): {
  value: unknown;
  type?: string;
} {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (
      'value' in obj &&
      keys.every((k) => k === 'value' || k === 'type') &&
      (obj.type === undefined || typeof obj.type === 'string')
    ) {
      return { value: obj.value, type: obj.type };
    }
  }
  return { value: raw };
}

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
  if (network === 'custom' && !config.horizonUrl && config.sorobanRpcUrl) {
    try {
      account = await getSorobanServer(network).getAccount(input.source_account);
    } catch (err) {
      throw new NetworkError(
        `Failed to load source account ${input.source_account} on ${network}: ${(err as Error).message}`,
        { source_account: input.source_account, network }
      );
    }
  } else {
    try {
      account = await horizon.loadAccount(input.source_account);
    } catch (horizonErr) {
      try {
        account = await getSorobanServer(network).getAccount(
          input.source_account
        );
      } catch (rpcErr) {
        throw new NetworkError(
          `Failed to load source account ${input.source_account} on ${network}: ${(horizonErr as Error).message} / ${(rpcErr as Error).message}`,
          { source_account: input.source_account, network }
        );
      }
    }
  }

  const builder = new TransactionBuilder(account, {
    fee: input.fee_stroops ?? BASE_FEE,
    networkPassphrase,
  });

  let hasSorobanOp = false;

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
      hasSorobanOp = true;
      const contract = new Contract(op.contract_id);
      const normalizedArgs = op.args.map(extractTypedArg);
      const needsSpec =
        op.resolve_spec === true ||
        (op.resolve_spec !== false && normalizedArgs.some((a) => !a.type));

      let spec: ContractSpecResult | undefined;
      if (needsSpec) {
        try {
          spec = await fetchContractSpecFromNetwork(op.contract_id, network);
        } catch (err) {
          if (op.resolve_spec === true || !(err instanceof XdrDecodeError)) {
            throw err;
          }
        }
      }

      let scArgs: xdr.ScVal[];
      if (spec) {
        const fnSpec = spec.functions.find((f) => f.name === op.method);
        if (!fnSpec) {
          const available = spec.functions.map((f) => f.name).join(', ');
          throw new ValidationError(
            `Method "${op.method}" not found on contract ${op.contract_id}. Available methods: ${available || '(none)'}`,
            { contract_id: op.contract_id, method: op.method }
          );
        }
        if (normalizedArgs.length !== fnSpec.inputs.length) {
          const sig = fnSpec.inputs.map((i) => `${i.name}: ${i.type}`).join(', ');
          throw new ValidationError(
            `Method "${op.method}(${sig})" expects ${fnSpec.inputs.length} argument(s), got ${normalizedArgs.length}.`,
            {
              contract_id: op.contract_id,
              method: op.method,
              expected_inputs: fnSpec.inputs,
            }
          );
        }
        scArgs = normalizedArgs.map((a, idx) =>
          convertJsonToScValWithSpec(
            a.value,
            a.type ?? fnSpec.inputs[idx].type,
            spec
          )
        );
      } else {
        scArgs = normalizedArgs.map((a) => convertJsonToScVal(a.value, a.type));
      }

      builder.addOperation(contract.call(op.method, ...scArgs));
    } else if (op.type === 'restore_footprint') {
      hasSorobanOp = true;
      builder.addOperation(Operation.restoreFootprint({}));
      if (op.soroban_data_xdr) {
        try {
          builder.setSorobanData(
            xdr.SorobanTransactionData.fromXDR(op.soroban_data_xdr, 'base64')
          );
        } catch (err) {
          throw new XdrDecodeError(
            `Invalid soroban_data_xdr: ${(err as Error).message}`
          );
        }
      } else if (op.ledger_keys && op.ledger_keys.length > 0) {
        const parsedKeys = op.ledger_keys.map((k) => {
          try {
            return xdr.LedgerKey.fromXDR(k, 'base64');
          } catch (err) {
            throw new XdrDecodeError(
              `Invalid LedgerKey XDR in restore_footprint: ${(err as Error).message}`
            );
          }
        });
        builder.setSorobanData(
          new SorobanDataBuilder().setReadWrite(parsedKeys).build()
        );
      }
    } else if (op.type === 'extend_footprint_ttl') {
      hasSorobanOp = true;
      builder.addOperation(
        Operation.extendFootprintTtl({ extendTo: op.extend_to })
      );
      const parsedKeys = op.ledger_keys.map((k) => {
        try {
          return xdr.LedgerKey.fromXDR(k, 'base64');
        } catch (err) {
          throw new XdrDecodeError(
            `Invalid LedgerKey XDR in extend_footprint_ttl: ${(err as Error).message}`
          );
        }
      });
      builder.setSorobanData(
        new SorobanDataBuilder().setReadOnly(parsedKeys).build()
      );
    }
  }

  if (input.memo) {
    builder.addMemo(Memo.text(input.memo));
  }

  builder.setTimeout(input.timeout_seconds);
  let tx = builder.build();

  let prepared = false;
  let minResourceFeeStroops: string | undefined;
  let restoreNeeded = false;
  let restorePreamble:
    | { min_resource_fee: string; transaction_data_xdr: string }
    | undefined;
  let simulationError: string | undefined;
  let simulationDiagnosis: ReturnType<typeof decodeSorobanError> | undefined;

  if (input.auto_prepare && hasSorobanOp) {
    const server = getSorobanServer(network);
    let simRes: rpc.Api.SimulateTransactionResponse;
    try {
      simRes = await server.simulateTransaction(tx);
    } catch (err) {
      throw new NetworkError(
        `Soroban RPC auto_prepare failed on ${network}: ${(err as Error).message}`,
        { network }
      );
    }

    if (rpc.Api.isSimulationSuccess(simRes)) {
      tx = rpc.assembleTransaction(tx, simRes).build();
      prepared = true;
      minResourceFeeStroops = simRes.minResourceFee;
    } else if (rpc.Api.isSimulationRestore(simRes)) {
      restoreNeeded = true;
      restorePreamble = {
        min_resource_fee: simRes.restorePreamble.minResourceFee,
        transaction_data_xdr: simRes.restorePreamble.transactionData
          .build()
          .toXDR('base64'),
      };
    } else if (rpc.Api.isSimulationError(simRes)) {
      simulationError = simRes.error;
      simulationDiagnosis = decodeSorobanError(simRes.error);
    }
  }

  const unsignedXdr = tx.toXDR();
  const sep7Uri = `web+stellar:tx?xdr=${encodeURIComponent(unsignedXdr)}&network_passphrase=${encodeURIComponent(networkPassphrase)}`;

  return {
    network,
    source_account: input.source_account,
    sequence: tx.sequence,
    fee_stroops: tx.fee,
    unsigned_xdr: unsignedXdr,
    sep7_uri: sep7Uri,
    prepared,
    ...(minResourceFeeStroops
      ? { min_resource_fee_stroops: minResourceFeeStroops }
      : {}),
    ...(restoreNeeded
      ? { restore_needed: true, restore_preamble: restorePreamble }
      : {}),
    ...(simulationError
      ? { simulation_error: simulationError, diagnosis: simulationDiagnosis }
      : {}),
    inspection: new XdrInspector(tx).inspect(),
    note: prepared
      ? 'Prepared & assembled unsigned XDR ready for external wallet signing or submit_transaction.'
      : 'Unsigned XDR ready for simulation (simulate_transaction) or external wallet signing.',
  };
}
