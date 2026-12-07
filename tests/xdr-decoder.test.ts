import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { ValidationError, XdrDecodeError } from '../src/errors.js';
import {
  convertJsonToScVal,
  decodeDiagnosticEvents,
  decodeLedgerEntryData,
  decodeLedgerKey,
  decodeScVal,
  decodeSorobanAuthEntry,
  decodeSorobanError,
  decodeTransactionEnvelope,
  decodeTransactionMeta,
  decodeTransactionResult,
  extractSorobanErrorFromEvents,
} from '../src/services/xdr-decoder.js';

describe('xdr-decoder service', () => {
  it('decodes Soroban Contract error #4', () => {
    const d = decodeSorobanError('HostError: Error(Contract, #4)');
    expect(d.category).toBe('Contract');
    expect(d.code).toBe('#4');
    expect(d.contract_error_code).toBe(4);
    expect(d.explanation).toContain('#4');
  });

  it('decodes Soroban Storage MissingValue', () => {
    const d = decodeSorobanError('HostError: Error(Storage, MissingValue)');
    expect(d.category).toBe('Storage');
    expect(d.code).toBe('MissingValue');
    expect(d.explanation).toContain('expired');
  });

  it('decodes Soroban Auth InvalidAction', () => {
    const d = decodeSorobanError('HostError: Error(Auth, InvalidAction)');
    expect(d.category).toBe('Auth');
    expect(d.code).toBe('InvalidAction');
    expect(d.suggested_fix).toContain('authorization');
  });

  it('decodes Soroban Budget ExceededLimit', () => {
    const d = decodeSorobanError('HostError: Error(Budget, ExceededLimit)');
    expect(d.category).toBe('Budget');
    expect(d.code).toBe('ExceededLimit');
  });

  it('decodes ScVal BigInt, Symbol, Vec, and Map into JSON-safe values', () => {
    const val = nativeToScVal({
      amount: 1_000_000_000_000n,
      tags: ['alpha', 'beta'],
    });
    const decoded = decodeScVal(val.toXDR('base64')) as Record<string, unknown>;
    expect(decoded.amount).toBe('1000000000000');
    expect(decoded.tags).toEqual(['alpha', 'beta']);
  });

  it('decodes a TransactionEnvelope XDR', () => {
    const src = Keypair.random().publicKey();
    const dst = Keypair.random().publicKey();
    const tx = new TransactionBuilder(new Account(src, '100'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dst,
          asset: Asset.native(),
          amount: '10',
        })
      )
      .setTimeout(60)
      .build();

    const summary = decodeTransactionEnvelope(tx.toXDR(), 'testnet');
    expect(summary.source_account).toBe(src);
    expect(summary.operations).toHaveLength(1);
    expect(summary.operations[0].type).toBe('payment');
    expect(summary.inspection.is_safe).toBe(true);
  });

  it('decodes an Account LedgerKey XDR', () => {
    const kp = Keypair.random();
    const lk = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: kp.xdrPublicKey() })
    );
    const decoded = decodeLedgerKey(lk.toXDR('base64'));
    expect(decoded.type).toBe('account');
    expect(decoded.account_id).toBe(kp.publicKey());
  });

  it('throws XdrDecodeError on invalid base64 ScVal', () => {
    expect(() => decodeScVal('not-valid-xdr!!!')).toThrow(XdrDecodeError);
  });

  it('decodes TTL LedgerEntryData', () => {
    const ttlEntry = xdr.LedgerEntryData.ttl(
      new xdr.TtlEntry({
        keyHash: Buffer.alloc(32, 0xab),
        liveUntilLedgerSeq: 123456,
      })
    );
    const decoded = decodeLedgerEntryData(ttlEntry.toXDR('base64')) as Record<
      string,
      unknown
    >;
    expect(decoded.type).toBe('ttl');
    expect(decoded.live_until_ledger_seq).toBe(123456);
    expect(decoded.key_hash).toBe('ab'.repeat(32));
  });

  it('decodes TransactionResult XDR', () => {
    const tr = new xdr.TransactionResult({
      feeCharged: 100n,
      result: xdr.TransactionResultResult.txBadAuth(),
      ext: xdr.TransactionResultExt.fromXdrObject({ v: 0 }),
    });
    const decoded = decodeTransactionResult(tr.toXDR('base64'));
    expect(decoded.fee_charged).toBe('100');
    expect(decoded.result_code).toBe('txBadAuth');
  });

  it('decodes TransactionMeta v3 XDR', () => {
    const meta = xdr.TransactionMeta.v3(
      new xdr.TransactionMetaV3({
        ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
        txChangesBefore: [],
        operations: [],
        txChangesAfter: [],
        sorobanMeta: new xdr.SorobanTransactionMeta({
          ext: xdr.SorobanTransactionMetaExt.fromXdrObject({ v: 0 }),
          events: [],
          returnValue: xdr.ScVal.scvU32(42),
          diagnosticEvents: [],
        }),
      })
    );
    const decoded = decodeTransactionMeta(meta.toXDR('base64'));
    expect(decoded.version).toBe('v3');
    expect(decoded.return_value).toBe(42);
  });

  it('decodes SorobanAuthorizationEntry XDR', () => {
    const contractId = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(contractId).toScAddress(),
              functionName: 'transfer',
              args: [xdr.ScVal.scvU32(7)],
            })
          ),
        subInvocations: [],
      }),
    });
    const decoded = decodeSorobanAuthEntry(entry.toXDR('base64'));
    expect(decoded.credentials_type).toBe('sorobanCredentialsSourceAccount');
    expect(decoded.root_invocation.contract_id).toBe(contractId);
    expect(decoded.root_invocation.function_name).toBe('transfer');
    expect(decoded.root_invocation.args).toEqual([7]);
  });

  it('converts JSON values to ScVal with and without type hints', () => {
    const g = Keypair.random().publicKey();
    expect(decodeScVal(convertJsonToScVal(g))).toBe(g);
    expect(decodeScVal(convertJsonToScVal('100000000000000000000', 'i128'))).toBe(
      '100000000000000000000'
    );
    expect(decodeScVal(convertJsonToScVal('deadbeef', 'bytes'))).toBe(
      'deadbeef'
    );
    expect(decodeScVal(convertJsonToScVal('hello', 'symbol'))).toBe('hello');
    expect(() => convertJsonToScVal('bad-address', 'address')).toThrow(
      ValidationError
    );
  });

  it('converts recursive and structured Soroban ScVal types (Vec, enum, struct, Option, Map, timepoint, duration)', () => {
    const g = Keypair.random().publicKey();

    // Enum tuple variant ['Balance', G...] -> [scvSymbol('Balance'), scvAddress(G...)]
    const enumVal = convertJsonToScVal(['Balance', g], 'enum');
    expect(enumVal.type).toBe('scvVec');
    expect(enumVal.vec[0].type).toBe('scvSymbol');
    expect(enumVal.vec[1].type).toBe('scvAddress');
    expect(decodeScVal(enumVal)).toEqual(['Balance', g]);

    // Vec<address>
    const vecAddr = convertJsonToScVal([g], 'Vec<address>');
    expect(vecAddr.vec[0].type).toBe('scvAddress');

    // Struct with sorted symbol keys
    const structVal = convertJsonToScVal(
      { z_addr: g, a_count: { value: 5, type: 'u32' } },
      'struct'
    );
    expect(structVal.type).toBe('scvMap');
    expect(structVal.map[0].key.type).toBe('scvSymbol');
    expect(structVal.map[0].key.sym.toString()).toBe('a_count');
    expect(structVal.map[1].val.type).toBe('scvAddress');

    // Option<u32>
    expect(convertJsonToScVal(null, 'Option<u32>').type).toBe('scvVoid');
    expect(decodeScVal(convertJsonToScVal(42, 'Option<u32>'))).toBe(42);

    // Map<symbol, i128>
    const mapVal = convertJsonToScVal({ alice: '1000' }, 'Map<symbol, i128>');
    expect(mapVal.map[0].key.type).toBe('scvSymbol');
    expect(mapVal.map[0].val.type).toBe('scvI128');

    // Timepoint & Duration
    expect(convertJsonToScVal('1700000000', 'timepoint').type).toBe('scvTimepoint');
    expect(convertJsonToScVal('3600', 'duration').type).toBe('scvDuration');
  });

  it('extractSorobanErrorFromEvents decodes structured scvError diagnostic events', () => {
    const contractErrEvent = new xdr.DiagnosticEvent({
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

    const contractDiag = extractSorobanErrorFromEvents(
      decodeDiagnosticEvents([contractErrEvent])
    );
    expect(contractDiag?.category).toBe('Contract');
    expect(contractDiag?.contract_error_code).toBe(4);

    const storageErrEvent = new xdr.DiagnosticEvent({
      inSuccessfulContractCall: false,
      event: new xdr.ContractEvent({
        ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
        type: xdr.ContractEventType.diagnostic,
        body: xdr.ContractEventBody.v0(
          new xdr.ContractEventV0({
            topics: [xdr.ScVal.scvSymbol('error')],
            data: xdr.ScVal.scvError(
              xdr.ScError.sceStorage(xdr.ScErrorCode.scecMissingValue)
            ),
          })
        ),
      }),
    });

    const storageDiag = extractSorobanErrorFromEvents(
      decodeDiagnosticEvents([storageErrEvent])
    );
    expect(storageDiag?.category).toBe('Storage');
    expect(storageDiag?.code).toBe('MissingValue');
  });
});
