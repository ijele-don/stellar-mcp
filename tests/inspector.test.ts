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

  const contractId = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
  const subContractId = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4';

  function buildSorobanInvokeTx(
    cId: string,
    fnName: string,
    args: xdr.ScVal[] = [],
    auth: xdr.SorobanAuthorizationEntry[] = []
  ) {
    return new TransactionBuilder(new Account(src, '1'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func: xdr.HostFunction.hostFunctionTypeInvokeContract(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(cId).toScAddress(),
              functionName: fnName,
              args,
            })
          ),
          auth,
        })
      )
      .setTimeout(60)
      .build();
  }

  it('keeps benign read-only Soroban invocations at LOW risk', () => {
    const tx = buildSorobanInvokeTx(contractId, 'balance', [
      new Address(src).toScVal(),
    ]);
    const report = new XdrInspector(tx).inspect();
    expect(report.is_safe).toBe(true);
    expect(report.risk_level).toBe(RiskLevel.LOW);
    expect(report.findings.some((f) => f.type === 'INVOKE_HOST_FUNCTION')).toBe(
      true
    );
  });

  it('flags Soroban WASM upgrades and admin privilege changes as HIGH risk', () => {
    const upgradeTx = buildSorobanInvokeTx(
      contractId,
      'update_current_contract_wasm',
      [xdr.ScVal.scvBytes(Buffer.alloc(32, 1))]
    );
    const upgradeReport = new XdrInspector(upgradeTx).inspect();
    expect(upgradeReport.is_safe).toBe(false);
    expect(upgradeReport.risk_level).toBe(RiskLevel.HIGH);
    expect(
      upgradeReport.findings.some((f) => f.type === 'SOROBAN_WASM_UPGRADE')
    ).toBe(true);

    const adminTx = buildSorobanInvokeTx(contractId, 'set_admin', [
      new Address(dst).toScVal(),
    ]);
    const adminReport = new XdrInspector(adminTx).inspect();
    expect(adminReport.is_safe).toBe(false);
    expect(adminReport.risk_level).toBe(RiskLevel.HIGH);
    expect(
      adminReport.findings.some((f) => f.type === 'SOROBAN_ADMIN_ACTION')
    ).toBe(true);
  });

  it('flags unlimited token approve as HIGH risk and bounded approve as MEDIUM risk', () => {
    const maxI128 = (1n << 127n) - 1n;
    const unlimitedTx = buildSorobanInvokeTx(contractId, 'approve', [
      new Address(src).toScVal(),
      new Address(dst).toScVal(),
      nativeToScVal(maxI128, { type: 'i128' }),
      nativeToScVal(1000, { type: 'u32' }),
    ]);
    const unlimitedReport = new XdrInspector(unlimitedTx).inspect();
    expect(unlimitedReport.risk_level).toBe(RiskLevel.HIGH);
    expect(
      unlimitedReport.findings.some(
        (f) => f.type === 'SOROBAN_UNLIMITED_APPROVAL'
      )
    ).toBe(true);

    const boundedTx = buildSorobanInvokeTx(contractId, 'approve', [
      new Address(src).toScVal(),
      new Address(dst).toScVal(),
      nativeToScVal(50_000_000n, { type: 'i128' }),
      nativeToScVal(1000, { type: 'u32' }),
    ]);
    const boundedReport = new XdrInspector(boundedTx).inspect();
    expect(boundedReport.risk_level).toBe(RiskLevel.MEDIUM);
    expect(
      boundedReport.findings.some((f) => f.type === 'SOROBAN_TOKEN_APPROVAL')
    ).toBe(true);
  });

  it('flags token transfer as MEDIUM and large transfer as HIGH risk', () => {
    const smallTx = buildSorobanInvokeTx(contractId, 'transfer', [
      new Address(src).toScVal(),
      new Address(dst).toScVal(),
      nativeToScVal(10_000_000n, { type: 'i128' }),
    ]);
    const smallReport = new XdrInspector(smallTx).inspect();
    expect(smallReport.risk_level).toBe(RiskLevel.MEDIUM);
    expect(
      smallReport.findings.some((f) => f.type === 'SOROBAN_TOKEN_TRANSFER')
    ).toBe(true);

    const largeTx = buildSorobanInvokeTx(contractId, 'transfer', [
      new Address(src).toScVal(),
      new Address(dst).toScVal(),
      nativeToScVal(50_000_000_000_000n, { type: 'i128' }),
    ]);
    const largeReport = new XdrInspector(largeTx).inspect();
    expect(largeReport.risk_level).toBe(RiskLevel.HIGH);
    expect(
      largeReport.findings.some((f) => f.type === 'SOROBAN_LARGE_TRANSFER')
    ).toBe(true);
  });

  it('flags uploadContractWasm as MEDIUM risk', () => {
    const tx = new TransactionBuilder(new Account(src, '1'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func: xdr.HostFunction.hostFunctionTypeUploadContractWasm(
            Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
          ),
          auth: [],
        })
      )
      .setTimeout(60)
      .build();

    const report = new XdrInspector(tx).inspect();
    expect(report.risk_level).toBe(RiskLevel.MEDIUM);
    expect(
      report.findings.some((f) => f.type === 'SOROBAN_UPLOAD_WASM')
    ).toBe(true);
  });

  it('walks nested SorobanAuthorizationEntry subInvocations and flags hidden high-risk calls', () => {
    const hiddenUpgradeSub = new xdr.SorobanAuthorizedInvocation({
      function:
        xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: new Address(subContractId).toScAddress(),
            functionName: 'upgrade',
            args: [xdr.ScVal.scvBytes(Buffer.alloc(32, 9))],
          })
        ),
      subInvocations: [],
    });

    const authEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function:
          xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(contractId).toScAddress(),
              functionName: 'swap',
              args: [],
            })
          ),
        subInvocations: [hiddenUpgradeSub],
      }),
    });

    const tx = buildSorobanInvokeTx(contractId, 'swap', [], [authEntry]);
    const report = new XdrInspector(tx).inspect();
    expect(report.is_safe).toBe(false);
    expect(report.risk_level).toBe(RiskLevel.HIGH);
    expect(
      report.findings.some((f) => f.type === 'SOROBAN_NESTED_AUTH')
    ).toBe(true);
    expect(
      report.findings.some((f) => f.type === 'SOROBAN_WASM_UPGRADE')
    ).toBe(true);
  });
});
