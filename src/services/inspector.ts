import {
  Asset,
  BASE_FEE,
  FeeBumpTransaction,
  Transaction,
} from '@stellar/stellar-sdk';

type InspectedOperation = Transaction['operations'][number];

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
        this.findings.push({
          level: RiskLevel.LOW,
          type: 'INVOKE_HOST_FUNCTION',
          message:
            'Invokes a Soroban host function. Always simulate first to verify auth tree, footprint, and resource fees.',
        });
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
