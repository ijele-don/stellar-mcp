import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { config } from '../src/config.js';
import { NotFoundError, SafetyPolicyError } from '../src/errors.js';
import { _resetContractSpecCache } from '../src/services/contract-spec.js';
import { analyzeContractStorage } from '../src/tools/analyze_contract_storage.js';
import {
  BuildTransactionInputSchema,
  buildTransaction,
} from '../src/tools/build_transaction.js';
import { callContract } from '../src/tools/call_contract.js';
import { decodeXdr } from '../src/tools/decode_xdr.js';
import { diagnoseSorobanError } from '../src/tools/diagnose_soroban_error.js';
import { fetchContractSpec } from '../src/tools/fetch_contract_spec.js';
import { getAccount } from '../src/tools/get_account.js';
import { getContractEvents } from '../src/tools/get_contract_events.js';
import { getNetworkStatus } from '../src/tools/get_network_status.js';
import { getTransaction } from '../src/tools/get_transaction.js';
import { inspectXdr } from '../src/tools/inspect_xdr.js';
import { simulateTransaction } from '../src/tools/simulate_transaction.js';
import { submitTransaction } from '../src/tools/submit_transaction.js';

const mockSorobanServer = {
  getHealth: vi.fn(),
  getLatestLedger: vi.fn(),
  getVersionInfo: vi.fn(),
  getAccount: vi.fn(),
  getTransaction: vi.fn(),
  getEvents: vi.fn(),
  getLedgerEntries: vi.fn(),
  simulateTransaction: vi.fn(),
  prepareTransaction: vi.fn(),
  sendTransaction: vi.fn(),
};

const mockHorizonServer = {
  loadAccount: vi.fn(),
  transactions: vi.fn(),
  submitTransaction: vi.fn(),
};

vi.mock('../src/services/networks.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/networks.js')>();
  return {
    ...actual,
    getSorobanServer: vi.fn(() => mockSorobanServer),
    getHorizonServer: vi.fn(() => mockHorizonServer),
  };
});

const CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

function makeSampleTx(source: string, seq = '100') {
  return new TransactionBuilder(new Account(source, seq), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: Keypair.random().publicKey(),
        asset: Asset.native(),
        amount: '5',
      })
    )
    .setTimeout(60)
    .build();
}

describe('MCP tool handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetContractSpecCache();
  });

  it('getNetworkStatus returns health, latest ledger, and rpc version', async () => {
    mockSorobanServer.getHealth.mockResolvedValue({
      status: 'healthy',
      latestLedger: 500,
      oldestLedger: 1,
      ledgerRetentionWindow: 499,
    });
    mockSorobanServer.getLatestLedger.mockResolvedValue({
      id: 'abc',
      sequence: 500,
      protocolVersion: '22',
    });
    mockSorobanServer.getVersionInfo.mockResolvedValue({
      version: '22.0.0',
      protocolVersion: 22,
      captiveCoreVersion: '22.0.0',
    });

    const res = await getNetworkStatus({ network: 'testnet' });
    expect(res.network).toBe('testnet');
    expect(res.latest_ledger.sequence).toBe(500);
    expect(res.rpc_version?.protocol_version).toBe(22);
  });

  it('getAccount loads balances, filters by asset_code, and throws NotFoundError on 404', async () => {
    const acctId = Keypair.random().publicKey();
    mockHorizonServer.loadAccount.mockResolvedValueOnce({
      accountId: () => acctId,
      sequenceNumber: () => '123',
      subentry_count: 1,
      thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
      signers: [{ key: acctId, weight: 1, type: 'ed25519_public_key' }],
      balances: [
        {
          asset_type: 'native',
          balance: '100.0000000',
          buying_liabilities: '0',
          selling_liabilities: '0',
        },
        {
          asset_type: 'credit_alphanum4',
          asset_code: 'USDC',
          asset_issuer: Keypair.random().publicKey(),
          balance: '50.0000000',
          limit: '1000',
          is_authorized: true,
        },
      ],
    });

    const res = await getAccount({
      account_id: acctId,
      asset_code: 'USDC',
      network: 'testnet',
    });
    expect(res.account_id).toBe(acctId);
    expect((res.balances as Array<{ asset_code: string }>).length).toBe(1);
    expect((res.balances as Array<{ asset_code: string }>)[0].asset_code).toBe('USDC');

    mockHorizonServer.loadAccount.mockRejectedValueOnce({
      response: { status: 404 },
    });
    await expect(
      getAccount({ account_id: acctId, network: 'testnet' })
    ).rejects.toThrow(NotFoundError);
  });

  it('getTransaction decodes RPC success, RPC failure diagnosis, Horizon fallback, and 404', async () => {
    const kp = Keypair.random();
    const tx = makeSampleTx(kp.publicKey());
    const txHash = 'a'.repeat(64);

    const okResult = new xdr.TransactionResult({
      feeCharged: 100n,
      result: xdr.TransactionResultResult.txSuccess([]),
      ext: xdr.TransactionResultExt.fromXdrObject({ v: 0 }),
    });

    mockSorobanServer.getTransaction.mockResolvedValueOnce({
      status: 'SUCCESS',
      ledger: 900,
      createdAt: 1700000000,
      envelopeXdr: tx.toEnvelope(),
      resultXdr: okResult,
      returnValue: xdr.ScVal.scvU32(99),
    });

    const rpcOk = await getTransaction({ tx_hash: txHash, network: 'testnet' });
    expect(rpcOk.source).toBe('soroban_rpc');
    expect(rpcOk.return_value).toBe(99);
    expect(rpcOk.result?.result_code).toBe('txSuccess');

    // Failed RPC transaction with structured scvError diagnostic event
    const failedEvent = new xdr.DiagnosticEvent({
      inSuccessfulContractCall: false,
      event: new xdr.ContractEvent({
        ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
        type: xdr.ContractEventType.diagnostic,
        body: xdr.ContractEventBody.v0(
          new xdr.ContractEventV0({
            topics: [xdr.ScVal.scvSymbol('error')],
            data: xdr.ScVal.scvError(xdr.ScError.sceContract(4)),
          })
        ),
      }),
    });
    mockSorobanServer.getTransaction.mockResolvedValueOnce({
      status: 'FAILED',
      ledger: 901,
      createdAt: 1700000001,
      envelopeXdr: tx.toEnvelope(),
      resultXdr: okResult,
      diagnosticEventsXdr: [failedEvent],
    });

    const rpcFailed = await getTransaction({ tx_hash: txHash, network: 'testnet' });
    expect(rpcFailed.status).toBe('FAILED');
    expect(rpcFailed.diagnosis?.category).toBe('Contract');
    expect(rpcFailed.diagnosis?.contract_error_code).toBe(4);
    expect(rpcFailed.failure_trace).toBeDefined();
    expect(rpcFailed.failure_trace?.failing_step).toBe('contract_logic');

    // Horizon fallback on NOT_FOUND
    mockSorobanServer.getTransaction.mockResolvedValueOnce({ status: 'NOT_FOUND' });
    mockHorizonServer.transactions.mockReturnValue({
      transaction: () => ({
        call: async () => ({
          successful: true,
          ledger_attr: 850,
          created_at: '2026-01-01T00:00:00Z',
          fee_charged: '100',
          operation_count: 1,
          envelope_xdr: tx.toXDR(),
          result_xdr: okResult.toXDR('base64'),
        }),
      }),
    });

    const horizonRes = await getTransaction({ tx_hash: txHash, network: 'testnet' });
    expect(horizonRes.source).toBe('horizon');
    expect(horizonRes.result?.result_code).toBe('txSuccess');

    // 404 on both
    mockSorobanServer.getTransaction.mockResolvedValueOnce({ status: 'NOT_FOUND' });
    mockHorizonServer.transactions.mockReturnValue({
      transaction: () => ({
        call: async () => {
          throw { response: { status: 404 } };
        },
      }),
    });
    await expect(
      getTransaction({ tx_hash: txHash, network: 'testnet' })
    ).rejects.toThrow(NotFoundError);
  });

  it('getContractEvents decodes topics and values', async () => {
    mockSorobanServer.getLatestLedger.mockResolvedValue({ sequence: 2000 });
    mockSorobanServer.getEvents.mockResolvedValue({
      latestLedger: 2000,
      events: [
        {
          id: 'ev-1',
          type: 'contract',
          ledger: 1995,
          ledgerClosedAt: '2026-01-01T00:00:00Z',
          contractId: { toString: () => CONTRACT_ID },
          txHash: 'b'.repeat(64),
          inSuccessfulContractCall: true,
          topic: [xdr.ScVal.scvSymbol('transfer')],
          value: xdr.ScVal.scvU32(50),
        },
      ],
    });

    const res = await getContractEvents({
      contract_id: CONTRACT_ID,
      event_type: 'contract',
      limit: 10,
      network: 'testnet',
    });
    expect(res.count).toBe(1);
    expect(res.events[0].topics).toEqual(['transfer']);
    expect(res.events[0].value).toBe(50);

    // Clamps start_ledger to oldestLedger, returns cursor, and forwards topics
    mockSorobanServer.getHealth.mockResolvedValueOnce({
      status: 'healthy',
      latestLedger: 2000,
      oldestLedger: 1800,
    });
    mockSorobanServer.getEvents.mockResolvedValueOnce({
      latestLedger: 2000,
      cursor: 'cursor-next-1',
      events: [],
    });
    const clamped = await getContractEvents({
      contract_id: CONTRACT_ID,
      event_type: 'system',
      topics: [['*']],
      limit: 20,
      network: 'testnet',
    });
    expect(clamped.start_ledger).toBe(1800);
    expect(clamped.cursor).toBe('cursor-next-1');
    expect(mockSorobanServer.getEvents).toHaveBeenLastCalledWith({
      startLedger: 1800,
      filters: [{ type: 'system', contractIds: [CONTRACT_ID], topics: [['*']] }],
      limit: 20,
    });

    // Encodes human-readable topic shorthand ("symbol:transfer", "address:G...", { value, type })
    const addr = Keypair.random().publicKey();
    mockSorobanServer.getHealth.mockResolvedValueOnce({
      status: 'healthy',
      latestLedger: 2000,
      oldestLedger: 1800,
    });
    mockSorobanServer.getEvents.mockResolvedValueOnce({
      latestLedger: 2000,
      events: [],
    });
    await getContractEvents({
      contract_id: CONTRACT_ID,
      event_type: 'contract',
      topics: [['symbol:transfer', `address:${addr}`, { value: 42, type: 'u32' }, '**']],
      limit: 20,
      network: 'testnet',
    });
    expect(mockSorobanServer.getEvents).toHaveBeenLastCalledWith({
      startLedger: 1800,
      filters: [
        {
          type: 'contract',
          contractIds: [CONTRACT_ID],
          topics: [
            [
              xdr.ScVal.scvSymbol('transfer').toXDR('base64'),
              new Address(addr).toScVal().toXDR('base64'),
              xdr.ScVal.scvU32(42).toXDR('base64'),
              '**',
            ],
          ],
        },
      ],
      limit: 20,
    });
  });

  it('fetchContractSpec returns SAC spec for Stellar Asset Contract', async () => {
    mockSorobanServer.getLedgerEntries.mockResolvedValue({
      entries: [
        {
          val: xdr.LedgerEntryData.contractData(
            new xdr.ContractDataEntry({
              ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
              contract: new Address(CONTRACT_ID).toScAddress(),
              key: xdr.ScVal.scvLedgerKeyContractInstance(),
              durability: xdr.ContractDataDurability.persistent,
              val: xdr.ScVal.scvContractInstance(
                new xdr.ScContractInstance({
                  executable:
                    xdr.ContractExecutable.contractExecutableStellarAsset(),
                  storage: null,
                })
              ),
            })
          ),
        },
      ],
    });

    const spec = await fetchContractSpec({
      contract_id: CONTRACT_ID,
      network: 'testnet',
    });
    expect(spec.is_stellar_asset_contract).toBe(true);
    expect(spec.functions.some((f) => f.name === 'transfer')).toBe(true);
  });

  it('simulateTransaction handles success (with auth & prepared_xdr), restore_needed, and error', async () => {
    const src = Keypair.random().publicKey();
    const invokeTx = new TransactionBuilder(new Account(src, '10'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: CONTRACT_ID,
          function: 'balance',
          args: [new Address(src).toScVal()],
        })
      )
      .setTimeout(60)
      .build();

    const dataBuilder = new SorobanDataBuilder()
      .setResources(1000, 100, 50)
      .setResourceFee(500);

    mockSorobanServer.simulateTransaction.mockResolvedValueOnce({
      id: 'sim-1',
      latestLedger: 100,
      minResourceFee: '500',
      transactionData: dataBuilder,
      events: [],
      result: {
        retval: xdr.ScVal.scvU32(777),
        auth: [
          new xdr.SorobanAuthorizationEntry({
            credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
            rootInvocation: new xdr.SorobanAuthorizedInvocation({
              function:
                xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                  new xdr.InvokeContractArgs({
                    contractAddress: new Address(CONTRACT_ID).toScAddress(),
                    functionName: 'balance',
                    args: [],
                  })
                ),
              subInvocations: [],
            }),
          }),
        ],
      },
      _parsed: true,
    });

    const ok = await simulateTransaction({
      xdr: invokeTx.toXDR(),
      network: 'testnet',
    });
    expect(ok.status).toBe('success');
    if (ok.status === 'success') {
      expect(ok.return_value).toBe(777);
      expect(ok.auth).toHaveLength(1);
      expect(ok.auth[0].root_invocation.function_name).toBe('balance');
      expect(ok.prepared_xdr).toBeDefined();
    }

    // Restore needed
    mockSorobanServer.simulateTransaction.mockResolvedValueOnce({
      id: 'sim-2',
      latestLedger: 100,
      minResourceFee: '500',
      transactionData: dataBuilder,
      events: [],
      restorePreamble: {
        minResourceFee: '900',
        transactionData: dataBuilder,
      },
      _parsed: true,
    });

    const restore = await simulateTransaction({
      xdr: invokeTx.toXDR(),
      network: 'testnet',
    });
    expect(restore.status).toBe('restore_needed');

    // Error
    mockSorobanServer.simulateTransaction.mockResolvedValueOnce({
      id: 'sim-3',
      latestLedger: 100,
      error: 'HostError: Error(Storage, MissingValue)',
      events: [
        xdr.DiagnosticEvent.fromXDR(
          new xdr.DiagnosticEvent({
            inSuccessfulContractCall: false,
            event: new xdr.ContractEvent({
              ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
              contractId: null,
              type: xdr.ContractEventType.diagnostic,
              body: xdr.ContractEventBody.v0(
                new xdr.ContractEventV0({
                  topics: [
                    xdr.ScVal.scvSymbol('fn_call'),
                    xdr.ScVal.scvBytes(Buffer.alloc(32, 0)),
                    xdr.ScVal.scvSymbol('get_item'),
                  ],
                  data: xdr.ScVal.scvVoid(),
                })
              ),
            }),
          }).toXDR('base64'),
          'base64'
        ),
      ],
      _parsed: true,
    });

    const errRes = await simulateTransaction({
      xdr: invokeTx.toXDR(),
      network: 'testnet',
    });
    expect(errRes.status).toBe('error');
    if (errRes.status === 'error') {
      expect(errRes.diagnosis.category).toBe('Storage');
      expect(errRes.failure_trace?.failing_function).toBe('get_item');
      expect(errRes.failure_trace?.failing_step).toBe('storage');
    }
  });

  it('diagnoseSorobanError decodes standard host errors', async () => {
    const res = await diagnoseSorobanError({
      error_message: 'HostError: Error(Auth, InvalidAction)',
    });
    expect(res.category).toBe('Auth');
    expect(res.code).toBe('InvalidAction');
  });

  it('analyzeContractStorage inspects instance, WASM code TTL, storage_keys, and recommendations', async () => {
    const wasmHash = Buffer.alloc(32, 0x11);
    const instanceKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(CONTRACT_ID).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      })
    );
    const instanceVal = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
        contract: new Address(CONTRACT_ID).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
            storage: [
              new xdr.ScMapEntry({
                key: xdr.ScVal.scvSymbol('admin'),
                val: xdr.ScVal.scvU32(1),
              }),
            ],
          })
        ),
      })
    );

    const codeKey = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: wasmHash })
    );
    const codeVal = xdr.LedgerEntryData.contractCode(
      new xdr.ContractCodeEntry({
        ext: xdr.ContractCodeEntryExt.fromXdrObject({ v: 0 }),
        hash: wasmHash,
        code: Buffer.alloc(16, 0),
      })
    );

    mockSorobanServer.getLatestLedger.mockResolvedValue({ sequence: 1000 });
    mockSorobanServer.getLedgerEntries
      .mockResolvedValueOnce({
        entries: [
          {
            key: instanceKey,
            val: instanceVal,
            liveUntilLedgerSeq: 1200, // expiring soon (< 7 days)
            lastModifiedLedgerSeq: 900,
          },
        ],
      })
      .mockResolvedValueOnce({
        entries: [
          {
            key: codeKey,
            val: codeVal,
            liveUntilLedgerSeq: 1000, // expired
            lastModifiedLedgerSeq: 800,
          },
        ],
      });

    const res = await analyzeContractStorage({
      contract_id: CONTRACT_ID,
      storage_keys: [{ key: 'counter', key_type: 'symbol', durability: 'persistent' }],
      size_threshold_bytes: 10,
      network: 'testnet',
    });

    expect(res.found_entries).toBe(2);
    expect(res.entries.map((e) => e.storage_type)).toEqual([
      'instance',
      'wasm_code',
    ]);
    expect(res.instance_storage_entries).toEqual([{ key: 'admin', value: 1 }]);
    expect(res.missing_keys).toHaveLength(1);
    expect(res.missing_keys?.[0].key_summary).toBe('counter');
    expect(res.recommendations.some((r) => r.severity === 'high')).toBe(true);
    expect(
      res.recommendations.some((r) => r.message.includes('not returned by RPC'))
    ).toBe(true);
  });

  it('inspectXdr and decodeXdr decode envelopes and TransactionResult', async () => {
    const tx = makeSampleTx(Keypair.random().publicKey());
    const inspected = await inspectXdr({ xdr: tx.toXDR(), network: 'testnet' });
    expect(inspected.operations[0].type).toBe('payment');

    const tr = new xdr.TransactionResult({
      feeCharged: 100n,
      result: xdr.TransactionResultResult.txSuccess([]),
      ext: xdr.TransactionResultExt.fromXdrObject({ v: 0 }),
    });
    const decoded = await decodeXdr({
      xdr: tr.toXDR('base64'),
      type: 'TransactionResult',
    });
    expect((decoded.decoded as { result_code: string }).result_code).toBe(
      'txSuccess'
    );
  });

  it('buildTransaction builds payment, restore_footprint, extend_footprint_ttl, and auto_prepare', async () => {
    const src = Keypair.random().publicKey();
    const dst = Keypair.random().publicKey();
    mockHorizonServer.loadAccount.mockResolvedValue(new Account(src, '50'));

    const paymentRes = await buildTransaction({
      source_account: src,
      operations: [{ type: 'payment', destination: dst, amount: '10', asset_code: 'XLM' }],
      timeout_seconds: 300,
      auto_prepare: false,
      network: 'testnet',
    });
    expect(paymentRes.unsigned_xdr).toBeTruthy();
    expect(paymentRes.prepared).toBe(false);

    const lk = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 1) })
    ).toXDR('base64');

    const extendRes = await buildTransaction({
      source_account: src,
      operations: [
        { type: 'extend_footprint_ttl', extend_to: 50000, ledger_keys: [lk] },
      ],
      timeout_seconds: 300,
      auto_prepare: false,
      network: 'testnet',
    });
    expect(extendRes.unsigned_xdr).toBeTruthy();

    // auto_prepare on invoke_contract
    const dataBuilder = new SorobanDataBuilder()
      .setResources(1000, 100, 50)
      .setResourceFee(300);
    mockSorobanServer.simulateTransaction.mockResolvedValueOnce({
      id: 'sim-prep',
      latestLedger: 100,
      minResourceFee: '300',
      transactionData: dataBuilder,
      events: [],
      result: { retval: xdr.ScVal.scvVoid(), auth: [] },
      _parsed: true,
    });

    const prepRes = await buildTransaction({
      source_account: src,
      operations: [
        {
          type: 'invoke_contract',
          contract_id: CONTRACT_ID,
          method: 'hello',
          args: [{ value: 'world', type: 'symbol' }],
        },
      ],
      timeout_seconds: 300,
      auto_prepare: true,
      network: 'testnet',
    });
    expect(prepRes.prepared).toBe(true);
    expect(prepRes.min_resource_fee_stroops).toBe('300');
  });

  it('submitTransaction blocks mainnet by default and decodes ERROR/SUCCESS on testnet', async () => {
    const kp = Keypair.random();
    const tx = makeSampleTx(kp.publicKey());

    await expect(
      submitTransaction({
        xdr: tx.toXDR(),
        sign: false,
        auto_prepare: false,
        wait_for_result: true,
        wait_timeout_ms: 5000,
        network: 'mainnet',
      })
    ).rejects.toThrow(SafetyPolicyError);

    // ERROR response with decoded TransactionResult
    mockSorobanServer.sendTransaction.mockResolvedValueOnce({
      status: 'ERROR',
      hash: 'c'.repeat(64),
      errorResult: new xdr.TransactionResult({
        feeCharged: 100n,
        result: xdr.TransactionResultResult.txBadSeq(),
        ext: xdr.TransactionResultExt.fromXdrObject({ v: 0 }),
      }),
    });

    const origKey = config.stellarSecretKey;
    config.stellarSecretKey = kp.secret();
    try {
      const errOut = await submitTransaction({
        xdr: tx.toXDR(),
        sign: true,
        auto_prepare: false,
        wait_for_result: true,
        wait_timeout_ms: 5000,
        network: 'testnet',
      });
      expect(errOut.status).toBe('ERROR');
      expect(errOut.decoded_error?.result_code).toBe('txBadSeq');
    } finally {
      config.stellarSecretKey = origKey;
    }

    // SUCCESS response after polling
    mockSorobanServer.sendTransaction.mockResolvedValueOnce({
      status: 'PENDING',
      hash: 'd'.repeat(64),
    });
    mockSorobanServer.getTransaction.mockResolvedValueOnce({
      status: 'SUCCESS',
      ledger: 999,
      createdAt: 1700000001,
    });

    const okOut = await submitTransaction({
      xdr: tx.toXDR(),
      sign: false,
      auto_prepare: false,
      wait_for_result: true,
      wait_timeout_ms: 5000,
      network: 'testnet',
    });
    expect(okOut.status).toBe('SUCCESS');
    expect(okOut.ledger).toBe(999);
  });

  it('submitTransaction handles TRY_AGAIN_LATER, restore_needed, and does not re-submit on polling errors', async () => {
    const kp = Keypair.random();
    const tx = makeSampleTx(kp.publicKey());

    // TRY_AGAIN_LATER returns immediately without polling
    mockSorobanServer.sendTransaction.mockResolvedValueOnce({
      status: 'TRY_AGAIN_LATER',
      hash: 'e'.repeat(64),
    });
    const retryOut = await submitTransaction({
      xdr: tx.toXDR(),
      sign: false,
      auto_prepare: false,
      wait_for_result: true,
      wait_timeout_ms: 5000,
      network: 'testnet',
    });
    expect(retryOut.status).toBe('TRY_AGAIN_LATER');
    expect(mockSorobanServer.getTransaction).not.toHaveBeenCalled();

    // Polling error does not fall back to Horizon submitTransaction
    mockSorobanServer.sendTransaction.mockResolvedValueOnce({
      status: 'PENDING',
      hash: 'f'.repeat(64),
    });
    mockSorobanServer.getTransaction
      .mockRejectedValueOnce(new Error('transient RPC timeout'))
      .mockResolvedValueOnce({
        status: 'SUCCESS',
        ledger: 1001,
        createdAt: 1700000002,
      });

    const pollOut = await submitTransaction({
      xdr: tx.toXDR(),
      sign: false,
      auto_prepare: false,
      wait_for_result: true,
      wait_timeout_ms: 5000,
      network: 'testnet',
    });
    expect(pollOut.status).toBe('SUCCESS');
    expect(mockHorizonServer.submitTransaction).not.toHaveBeenCalled();

    // auto_prepare returns restore_needed with restore_preamble
    const dataBuilder = new SorobanDataBuilder()
      .setResources(1000, 100, 50)
      .setResourceFee(500);
    mockSorobanServer.simulateTransaction.mockResolvedValueOnce({
      id: 'sim-restore',
      latestLedger: 100,
      minResourceFee: '500',
      transactionData: dataBuilder,
      events: [],
      restorePreamble: {
        minResourceFee: '900',
        transactionData: dataBuilder,
      },
      _parsed: true,
    });

    const restoreOut = await submitTransaction({
      xdr: tx.toXDR(),
      sign: false,
      auto_prepare: true,
      wait_for_result: true,
      wait_timeout_ms: 5000,
      network: 'testnet',
    });
    expect(restoreOut.status).toBe('restore_needed');
    expect('restore_preamble' in restoreOut && restoreOut.restore_preamble).toBeDefined();
    expect(mockSorobanServer.sendTransaction).toHaveBeenCalledTimes(2);
  });

  it('buildTransaction falls back to Soroban RPC getAccount and rejects >28-byte UTF-8 memos', async () => {
    const src = Keypair.random().publicKey();
    const dst = Keypair.random().publicKey();

    mockHorizonServer.loadAccount.mockRejectedValueOnce(new Error('Horizon unavailable'));
    mockSorobanServer.getAccount.mockResolvedValueOnce(new Account(src, '77'));

    const res = await buildTransaction({
      source_account: src,
      operations: [{ type: 'payment', destination: dst, amount: '5', asset_code: 'XLM' }],
      timeout_seconds: 300,
      auto_prepare: false,
      network: 'testnet',
    });
    expect(res.sequence).toBe('78');

    expect(() =>
      BuildTransactionInputSchema.parse({
        source_account: src,
        operations: [{ type: 'payment', destination: dst, amount: '5' }],
        memo: '🚀'.repeat(10),
      })
    ).toThrow();
  });

  it('callContract validates against SAC spec, simulates read-only, and returns sep7_uri on buildTransaction', async () => {
    const src = Keypair.random().publicKey();
    const instanceVal = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
        contract: new Address(CONTRACT_ID).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
            storage: [],
          })
        ),
      })
    );

    mockSorobanServer.getLedgerEntries.mockResolvedValue({
      entries: [{ val: instanceVal }],
    });

    const dataBuilder = new SorobanDataBuilder()
      .setResources(500, 50, 0)
      .setResourceFee(120);
    mockSorobanServer.simulateTransaction.mockResolvedValueOnce({
      id: 'sim-read',
      latestLedger: 200,
      minResourceFee: '120',
      transactionData: dataBuilder,
      events: [],
      result: { retval: xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: 5000000n })), auth: [] },
      _parsed: true,
    });

    const res = await callContract({
      contract_id: CONTRACT_ID,
      method: 'balance',
      args: [src],
      network: 'testnet',
    });

    expect(res.status).toBe('success');
    if (res.status === 'success') {
      expect(res.return_types).toEqual(['i128']);
      expect(res.return_value).toBe('5000000');
    }

    await expect(
      callContract({
        contract_id: CONTRACT_ID,
        method: 'nonexistent_fn',
        args: [],
        network: 'testnet',
      })
    ).rejects.toThrow(/not found on contract/);

    mockSorobanServer.simulateTransaction.mockResolvedValueOnce({
      id: 'sim-call-err',
      latestLedger: 100,
      error: 'HostError: Error(Auth, InvalidAction)',
      events: [
        xdr.DiagnosticEvent.fromXDR(
          new xdr.DiagnosticEvent({
            inSuccessfulContractCall: false,
            event: new xdr.ContractEvent({
              ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
              contractId: null,
              type: xdr.ContractEventType.diagnostic,
              body: xdr.ContractEventBody.v0(
                new xdr.ContractEventV0({
                  topics: [
                    xdr.ScVal.scvSymbol('fn_call'),
                    xdr.ScVal.scvBytes(Buffer.alloc(32, 0)),
                    xdr.ScVal.scvSymbol('balance'),
                  ],
                  data: xdr.ScVal.scvVoid(),
                })
              ),
            }),
          }).toXDR('base64'),
          'base64'
        ),
      ],
      _parsed: true,
    });

    const callErr = await callContract({
      contract_id: CONTRACT_ID,
      method: 'balance',
      args: [src],
      network: 'testnet',
    });
    expect(callErr.status).toBe('error');
    if (callErr.status === 'error') {
      expect(callErr.failure_trace?.failing_function).toBe('balance');
      expect(callErr.failure_trace?.failing_step).toBe('auth');
    }

    mockHorizonServer.loadAccount.mockResolvedValueOnce(new Account(src, '10'));
    const built = await buildTransaction({
      source_account: src,
      operations: [
        {
          type: 'invoke_contract',
          contract_id: CONTRACT_ID,
          method: 'balance',
          args: [src],
        },
      ],
      timeout_seconds: 300,
      auto_prepare: false,
      network: 'testnet',
    });
    expect(built.sep7_uri).toMatch(/^web\+stellar:tx\?xdr=/);
    expect(built.sep7_uri).toContain('network_passphrase=');
  });
});
