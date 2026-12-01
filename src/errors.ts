export enum ErrorCode {
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  NETWORK_ERROR = 'NETWORK_ERROR',
  NOT_FOUND = 'NOT_FOUND',
  SAFETY_POLICY_ERROR = 'SAFETY_POLICY_ERROR',
  XDR_DECODE_ERROR = 'XDR_DECODE_ERROR',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
}

export type ErrorDetails = Record<string, unknown>;

export class StellarMcpError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: ErrorDetails
  ) {
    super(message);
    this.name = 'StellarMcpError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends StellarMcpError {
  constructor(message: string, details?: ErrorDetails) {
    super(ErrorCode.VALIDATION_ERROR, message, details);
    this.name = 'ValidationError';
  }
}

export class NetworkError extends StellarMcpError {
  constructor(message: string, details?: ErrorDetails) {
    super(ErrorCode.NETWORK_ERROR, message, details);
    this.name = 'NetworkError';
  }
}

export class NotFoundError extends StellarMcpError {
  constructor(message: string, details?: ErrorDetails) {
    super(ErrorCode.NOT_FOUND, message, details);
    this.name = 'NotFoundError';
  }
}

export class SafetyPolicyError extends StellarMcpError {
  constructor(message: string, details?: ErrorDetails) {
    super(ErrorCode.SAFETY_POLICY_ERROR, message, details);
    this.name = 'SafetyPolicyError';
  }
}

export class XdrDecodeError extends StellarMcpError {
  constructor(message: string, details?: ErrorDetails) {
    super(ErrorCode.XDR_DECODE_ERROR, message, details);
    this.name = 'XdrDecodeError';
  }
}

export interface FormattedErrorResponse {
  error: {
    code: ErrorCode;
    message: string;
    details?: ErrorDetails;
  };
}

export function formatErrorResponse(err: unknown): FormattedErrorResponse {
  if (err instanceof StellarMcpError) {
    return {
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    };
  }

  if (err instanceof Error) {
    return {
      error: {
        code: ErrorCode.INTERNAL_ERROR,
        message: err.message,
      },
    };
  }

  return {
    error: {
      code: ErrorCode.INTERNAL_ERROR,
      message: String(err),
    },
  };
}
