import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { RiskLevel, XdrInspector } from '../src/services/inspector.js';

describe('XdrInspector', () => {
  const src = Keypair.random().publicKey();
  const dst = Keypair.random().publicKey();

  it('marks a standard payment as LOW risk and safe', () => {
    const tx = new TransactionBuilder(new Account(src, '1'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dst,
          asset: Asset.native(),
          amount: '5',
        })
      )
      .setTimeout(60)
      .build();

    const report = new XdrInspector(tx).inspect();
    expect(report.is_safe).toBe(true);
    expect(report.risk_level).toBe(RiskLevel.LOW);
  });

  it('flags accountMerge as HIGH risk', () => {
    const tx = new TransactionBuilder(new Account(src, '1'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.accountMerge({ destination: dst }))
      .setTimeout(60)
      .build();

    const report = new XdrInspector(tx).inspect();
    expect(report.is_safe).toBe(false);
    expect(report.risk_level).toBe(RiskLevel.HIGH);
    expect(report.findings.some((f) => f.type === 'ACCOUNT_MERGE')).toBe(true);
  });

  it('flags setOptions signer change as HIGH risk', () => {
    const signer = Keypair.random().publicKey();
    const tx = new TransactionBuilder(new Account(src, '1'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.setOptions({
          signer: { ed25519PublicKey: signer, weight: 1 },
        })
      )
      .setTimeout(60)
      .build();

    const report = new XdrInspector(tx).inspect();
    expect(report.is_safe).toBe(false);
    expect(report.risk_level).toBe(RiskLevel.HIGH);
    expect(report.findings.some((f) => f.type === 'SIGNER_CHANGE')).toBe(true);
  });

  it('flags excessive fee as MEDIUM risk', () => {
    const tx = new TransactionBuilder(new Account(src, '1'), {
      fee: String(Number(BASE_FEE) * 200),
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: dst,
          asset: Asset.native(),
          amount: '1',
        })
      )
      .setTimeout(60)
      .build();

    const report = new XdrInspector(tx).inspect();
    expect(report.is_safe).toBe(false);
    expect(report.risk_level).toBe(RiskLevel.MEDIUM);
    expect(report.findings.some((f) => f.type === 'EXCESSIVE_FEE')).toBe(true);
  });
});
