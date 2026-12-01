import { Networks } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { SafetyPolicyError } from '../src/errors.js';
import {
  assertWriteAllowed,
  resolveNetworkConfig,
} from '../src/services/networks.js';

describe('networks service', () => {
  it('resolves testnet preset', () => {
    const res = resolveNetworkConfig('testnet');
    expect(res.network).toBe('testnet');
    expect(res.networkPassphrase).toBe(Networks.TESTNET);
    expect(res.horizonUrl).toBe('https://horizon-testnet.stellar.org');
    expect(res.sorobanRpcUrl).toBe('https://soroban-testnet.stellar.org');
  });

  it('resolves mainnet preset', () => {
    const res = resolveNetworkConfig('mainnet');
    expect(res.network).toBe('mainnet');
    expect(res.networkPassphrase).toBe(Networks.PUBLIC);
    expect(res.horizonUrl).toBe('https://horizon.stellar.org');
    expect(res.sorobanRpcUrl).toBe('https://soroban-rpc.stellar.org');
  });

  it('resolves local quickstart preset', () => {
    const res = resolveNetworkConfig('local');
    expect(res.network).toBe('local');
    expect(res.networkPassphrase).toBe(Networks.STANDALONE);
    expect(res.horizonUrl).toBe('http://localhost:8000');
    expect(res.sorobanRpcUrl).toBe('http://localhost:8000/soroban/rpc');
  });

  it('blocks mainnet writes by default', () => {
    expect(() => assertWriteAllowed('mainnet', false)).toThrow(SafetyPolicyError);
  });

  it('allows mainnet writes when explicitly enabled', () => {
    expect(() => assertWriteAllowed('mainnet', true)).not.toThrow();
  });

  it('allows testnet and local writes by default', () => {
    expect(() => assertWriteAllowed('testnet', false)).not.toThrow();
    expect(() => assertWriteAllowed('local', false)).not.toThrow();
  });
});
