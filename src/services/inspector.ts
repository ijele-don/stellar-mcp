import {
  Address,
  Asset,
  BASE_FEE,
  FeeBumpTransaction,
  Transaction,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

type InspectedOperation = Transaction['operations'][number];

const UNLIMITED_APPROVAL_THRESHOLD = 1n << 120n;
const LARGE_TRANSFER_THRESHOLD = 10_000_000_000_000n; // 1,000,000 units at 7 decimals

const WASM_UPGRADE_FUNCTIONS = new Set([
  'update_current_contract_wasm',
  'upgrade',
  'upgrade_wasm',
  'set_wasm',
  'migrate_wasm',
]);

const ADMIN_PRIVILEGE_FUNCTIONS = new Set([
  'set_admin',
  'transfer_admin',
  'transfer_ownership',
  'set_owner',
  'grant_role',
  'revoke_role',
  'set_authorized',
  'clawback',
  'mint',
]);

export enum RiskLevel {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
}

export interface Finding {
  level: RiskLevel;
  type: string;
  message: string;
}

export interface InspectionReport {
  is_safe: boolean;
  risk_level: RiskLevel;
  findings: Finding[];
  operation_count: number;
  total_fee: string;
  summary: string;
}

/**
 * XdrInspector parses and analyzes Stellar transactions for potential security risks.
 */
export class XdrInspector {
  private findings: Finding[] = [];

  constructor(private readonly tx: Transaction | FeeBumpTransaction) {}

  inspect(): InspectionReport {
    this.findings = [];

    const innerTx =
      this.tx instanceof FeeBumpTransaction ? this.tx.innerTransaction : this.tx;
    const operations = innerTx.operations;

    this.checkFees(operations.length);

    for (const op of operations) {
      this.inspectOperation(op);
    }

    const riskLevel = this.calculateOverallRisk();

    return {
      is_safe: riskLevel === RiskLevel.LOW,
      risk_level: riskLevel,
      findings: this.findings,
      operation_count: operations.length,
      total_fee: this.tx.fee,
      summary: this.generateSummary(operations, riskLevel),
    };
  }

  private checkFees(opCount: number): void {
    const fee = BigInt(this.tx.fee);
    const count = BigInt(Math.max(opCount, 1));
    const baseFee = BigInt(BASE_FEE);

    if (fee > baseFee * count * 100n) {
      this.findings.push({
        level: RiskLevel.MEDIUM,
        type: 'EXCESSIVE_FEE',
        message: `Transaction fee (${fee} stroops) is >100x base fee for ${opCount} operation(s).`,
      });
    }
  }

  private inspectOperation(op: InspectedOperation): void {
    switch (op.type) {
      case 'accountMerge':
        this.findings.push({
          level: RiskLevel.HIGH,
          type: 'ACCOUNT_MERGE',
          message: `DANGEROUS: Permanently deletes account ${op.source || 'source'} and transfers all XLM to ${op.destination}.`,
        });
        break;

      case 'setOptions':
        if (op.signer) {
          this.findings.push({
            level: RiskLevel.HIGH,
            type: 'SIGNER_CHANGE',
            message:
              'CRITICAL: Modifies account signers, which can grant or revoke account control.',
          });
        }
        if (
          op.masterWeight !== undefined ||
          op.lowThreshold !== undefined ||
          op.medThreshold !== undefined ||
          op.highThreshold !== undefined
        ) {
          this.findings.push({
            level: RiskLevel.MEDIUM,
            type: 'THRESHOLD_CHANGE',
            message: 'Modifies account thresholds or master weight.',
          });
        }
        break;

      case 'clawback':
      case 'clawbackClaimableBalance':
        this.findings.push({
          level: RiskLevel.HIGH,
          type: 'CLAWBACK',
          message: `Clawback operation (${op.type}) burns or reclaims issued asset balances.`,
        });
        break;

      case 'revokeAccountSponsorship':
      case 'revokeTrustlineSponsorship':
      case 'revokeOfferSponsorship':
      case 'revokeDataSponsorship':
      case 'revokeClaimableBalanceSponsorship':
      case 'revokeLiquidityPoolSponsorship':
      case 'revokeSignerSponsorship':
        this.findings.push({
          level: RiskLevel.MEDIUM,
          type: 'REVOKE_SPONSORSHIP',
          message: `Revokes ledger entry sponsorship (${op.type}), altering reserve responsibility.`,
        });
        break;

      case 'invokeHostFunction':
        this.inspectInvokeHostFunction(op);
        break;

      case 'changeTrust': {
        const line = op.line;
        let assetLabel = 'Liquidity Pool Asset';
        if (line instanceof Asset) {
          assetLabel = line.isNative()
            ? 'XLM'
            : `${line.getCode()}:${line.getIssuer()}`;
        }
        this.findings.push({
          level: RiskLevel.LOW,
          type: 'CHANGE_TRUST',
          message: `Modifies trustline for ${assetLabel} (limit: ${op.limit}).`,
        });
        break;
      }

      default:
        break;
    }
  }

  private addFinding(finding: Finding): void {
    const duplicate = this.findings.some(
      (f) => f.type === finding.type && f.message === finding.message
    );
    if (!duplicate) {
      this.findings.push(finding);
    }
  }

  private inspectInvokeHostFunction(
    op: Extract<InspectedOperation, { type: 'invokeHostFunction' }>
  ): void {
    const func = op.func;
    let baseMessage =
      'Invokes a Soroban host function. Always simulate first to verify auth tree, footprint, and resource fees.';

    if (func.type === 'hostFunctionTypeInvokeContract') {
      const invoke = func.invokeContract;
      const contractId = this.safeFormatScAddress(invoke.contractAddress);
      const fnName = this.safeDecodeSymbol(invoke.functionName);
      baseMessage = `Invokes Soroban contract ${contractId}::${fnName}. Always simulate first to verify auth tree, footprint, and resource fees.`;
      this.addFinding({
        level: RiskLevel.LOW,
        type: 'INVOKE_HOST_FUNCTION',
        message: baseMessage,
      });
      this.inspectSorobanInvocation(
        contractId,
        fnName,
        invoke.args,
        'host invocation'
      );
    } else {
      this.addFinding({
        level: RiskLevel.LOW,
        type: 'INVOKE_HOST_FUNCTION',
        message: baseMessage,
      });

      if (func.type === 'hostFunctionTypeUploadContractWasm') {
        this.addFinding({
          level: RiskLevel.MEDIUM,
          type: 'SOROBAN_UPLOAD_WASM',
          message: `Uploads contract WASM bytecode (${func.wasm.length} bytes) to the ledger.`,
        });
      } else if (
        func.type === 'hostFunctionTypeCreateContract' ||
        func.type === 'hostFunctionTypeCreateContractV2'
      ) {
        this.addFinding({
          level: RiskLevel.MEDIUM,
          type: 'SOROBAN_CREATE_CONTRACT',
          message: 'Deploys a new Soroban contract instance.',
        });
      }
    }

    if (op.auth && op.auth.length > 0) {
      for (const entry of op.auth) {
        this.inspectAuthInvocationTree(entry.rootInvocation, true);
      }
    }
  }

  private inspectAuthInvocationTree(
    invocation: xdr.SorobanAuthorizedInvocation,
    isRoot: boolean
  ): void {
    const fn = invocation.function;
    const subInvocations = invocation.subInvocations ?? [];

    if (isRoot && subInvocations.length > 0) {
      const subTargets = this.collectSubInvocationLabels(subInvocations);
      this.addFinding({
        level: RiskLevel.MEDIUM,
        type: 'SOROBAN_NESTED_AUTH',
        message: `Authorization entry authorizes nested sub-invocations: ${subTargets.join(', ')}.`,
      });
    }

    if (fn.type === 'sorobanAuthorizedFunctionTypeContractFn') {
      const cf = fn.contractFn;
      const contractId = this.safeFormatScAddress(cf.contractAddress);
      const fnName = this.safeDecodeSymbol(cf.functionName);
      this.inspectSorobanInvocation(
        contractId,
        fnName,
        cf.args,
        isRoot ? 'auth root' : 'auth sub-invocation'
      );
    } else if (
      fn.type === 'sorobanAuthorizedFunctionTypeCreateContractHostFn' ||
      fn.type === 'sorobanAuthorizedFunctionTypeCreateContractV2HostFn'
    ) {
      this.addFinding({
        level: RiskLevel.MEDIUM,
        type: 'SOROBAN_CREATE_CONTRACT',
        message: `Authorization entry permits deploying a new Soroban contract (${isRoot ? 'auth root' : 'auth sub-invocation'}).`,
      });
    }

    for (const sub of subInvocations) {
      this.inspectAuthInvocationTree(sub, false);
    }
  }

  private collectSubInvocationLabels(
    subInvocations: xdr.SorobanAuthorizedInvocation[]
  ): string[] {
    const labels: string[] = [];
    for (const sub of subInvocations) {
      const fn = sub.function;
      if (fn.type === 'sorobanAuthorizedFunctionTypeContractFn') {
        const contractId = this.safeFormatScAddress(fn.contractFn.contractAddress);
        const fnName = this.safeDecodeSymbol(fn.contractFn.functionName);
        labels.push(`${contractId}::${fnName}`);
      } else {
        labels.push(fn.type);
      }
      if (sub.subInvocations?.length) {
        labels.push(...this.collectSubInvocationLabels(sub.subInvocations));
      }
    }
    return labels;
  }

  private inspectSorobanInvocation(
    contractId: string,
    fnName: string,
    args: xdr.ScVal[],
    context: string
  ): void {
    const fn = fnName.toLowerCase();

    if (WASM_UPGRADE_FUNCTIONS.has(fn)) {
      this.addFinding({
        level: RiskLevel.HIGH,
        type: 'SOROBAN_WASM_UPGRADE',
        message: `CRITICAL: ${contractId}::${fnName} (${context}) upgrades contract WASM code, which can replace all contract logic.`,
      });
      return;
    }

    if (ADMIN_PRIVILEGE_FUNCTIONS.has(fn)) {
      this.addFinding({
        level: RiskLevel.HIGH,
        type: 'SOROBAN_ADMIN_ACTION',
        message: `HIGH RISK: ${contractId}::${fnName} (${context}) modifies contract admin/role privileges or privileged asset state.`,
      });
      return;
    }

    if (fn === 'approve') {
      const spender = this.safeDecodeArgSummary(args[1]);
      const amount = this.safeDecodeBigInt(args[2]);
      if (amount !== undefined && amount >= UNLIMITED_APPROVAL_THRESHOLD) {
        this.addFinding({
          level: RiskLevel.HIGH,
          type: 'SOROBAN_UNLIMITED_APPROVAL',
          message: `HIGH RISK: ${contractId}::approve grants effectively unlimited token allowance (${amount}) to ${spender}.`,
        });
      } else if (amount !== undefined && amount > 0n) {
        this.addFinding({
          level: RiskLevel.MEDIUM,
          type: 'SOROBAN_TOKEN_APPROVAL',
          message: `Grants token allowance of ${amount} to ${spender} on ${contractId}.`,
        });
      }
      return;
    }

    if (fn === 'transfer' || fn === 'transfer_from') {
      const amountIdx = fn === 'transfer' ? 2 : 3;
      const amount = this.safeDecodeBigInt(args[amountIdx]);
      if (amount !== undefined && amount >= LARGE_TRANSFER_THRESHOLD) {
        this.addFinding({
          level: RiskLevel.HIGH,
          type: 'SOROBAN_LARGE_TRANSFER',
          message: `Large token ${fnName} of ${amount} stroops/units on ${contractId} (${context}).`,
        });
      } else {
        this.addFinding({
          level: RiskLevel.MEDIUM,
          type: 'SOROBAN_TOKEN_TRANSFER',
          message: `Token ${fnName}${amount !== undefined ? ` of ${amount}` : ''} on ${contractId} (${context}).`,
        });
      }
      return;
    }

    if (fn === 'burn' || fn === 'burn_from') {
      const amountIdx = fn === 'burn' ? 1 : 2;
      const amount = this.safeDecodeBigInt(args[amountIdx]);
      this.addFinding({
        level:
          amount !== undefined && amount >= LARGE_TRANSFER_THRESHOLD
            ? RiskLevel.HIGH
            : RiskLevel.MEDIUM,
        type: 'SOROBAN_TOKEN_BURN',
        message: `Token ${fnName}${amount !== undefined ? ` of ${amount}` : ''} on ${contractId} (${context}).`,
      });
    }
  }

  private safeFormatScAddress(addr: xdr.ScAddress): string {
    try {
      return Address.fromScAddress(addr).toString();
    } catch {
      return addr.type;
    }
  }

  private safeDecodeSymbol(val: unknown): string {
    if (Buffer.isBuffer(val)) {
      return val.toString('utf8');
    }
    return String(val ?? '');
  }

  private safeDecodeBigInt(scVal?: xdr.ScVal): bigint | undefined {
    if (!scVal) return undefined;
    try {
      const native = scValToNative(scVal);
      if (typeof native === 'bigint') return native;
      if (typeof native === 'number' && Number.isFinite(native)) {
        return BigInt(Math.trunc(native));
      }
    } catch {
      // Ignore unparseable ScVal amounts
    }
    return undefined;
  }

  private safeDecodeArgSummary(scVal?: xdr.ScVal): string {
    if (!scVal) return 'unknown';
    try {
      const native = scValToNative(scVal);
      return String(native);
    } catch {
      return scVal.type;
    }
  }

  private calculateOverallRisk(): RiskLevel {
    if (this.findings.some((f) => f.level === RiskLevel.HIGH)) {
      return RiskLevel.HIGH;
    }
    if (this.findings.some((f) => f.level === RiskLevel.MEDIUM)) {
      return RiskLevel.MEDIUM;
    }
    return RiskLevel.LOW;
  }

  private generateSummary(
    operations: InspectedOperation[],
    riskLevel: RiskLevel
  ): string {
    const types = Array.from(new Set(operations.map((o) => o.type))).join(', ');
    return `Transaction has ${operations.length} operation(s) [${types || 'none'}]; overall risk: ${riskLevel}.`;
  }
}
