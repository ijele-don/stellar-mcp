import { Networks } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it } from 'vitest';

import { config } from '../src/config.js';
import { SafetyPolicyError } from '../src/errors.js';
import {
  assertWriteAllowed,
  resolveNetworkConfig,
} from '../src/services/networks.js';

describe('networks service', () => {
  const origMainnetRpc = config.mainnetSorobanRpcUrl;
  const origHorizon = config.horizonUrl;
  const origSoroban = config.sorobanRpcUrl;
  const origPassphrase = config.networkPassphrase;

  afterEach(() => {
    config.mainnetSorobanRpcUrl = origMainnetRpc;
    config.horizonUrl = origHorizon;
    config.sorobanRpcUrl = origSoroban;
    config.networkPassphrase = origPassphrase;
  });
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
    expect(res.sorobanRpcUrl).toBe('https://mainnet.sorobanrpc.com');
  });

  it('applies MAINNET_SOROBAN_RPC_URL override when resolving mainnet', () => {
    config.mainnetSorobanRpcUrl = 'https://custom-mainnet-rpc.example.com';
    const res = resolveNetworkConfig('mainnet');
    expect(res.sorobanRpcUrl).toBe('https://custom-mainnet-rpc.example.com');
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

  it('blocks custom network writes when networkPassphrase is mainnet PUBLIC', () => {
    config.sorobanRpcUrl = 'https://custom-rpc.example.com';
    config.networkPassphrase = Networks.PUBLIC;
    expect(() => assertWriteAllowed('custom', false)).toThrow(SafetyPolicyError);
    expect(() => assertWriteAllowed('custom', true)).not.toThrow();
  });
});
