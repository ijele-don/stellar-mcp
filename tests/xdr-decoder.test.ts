import {
  Account,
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

import {
  decodeLedgerKey,
  decodeScVal,
  decodeSorobanError,
  decodeTransactionEnvelope,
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
});
