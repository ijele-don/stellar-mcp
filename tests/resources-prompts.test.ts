import { Address, Keypair, xdr } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NotFoundError, ValidationError } from '../src/errors.js';
import { createMcpServer } from '../src/index.js';
import { getPrompt } from '../src/prompts.js';
import { readResource } from '../src/resources.js';

const mockSorobanServer = {
  getHealth: vi.fn(),
  getLatestLedger: vi.fn(),
  getVersionInfo: vi.fn(),
  getLedgerEntries: vi.fn(),
};

const mockHorizonServer = {
  loadAccount: vi.fn(),
};

vi.mock('../src/services/networks.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/networks.js')>();
  return {
    ...actual,
    getSorobanServer: vi.fn(() => mockSorobanServer),
    getHorizonServer: vi.fn(() => mockHorizonServer),
  };
});

describe('MCP resources, prompts, and server factory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads stellar://network/status resource', async () => {
    mockSorobanServer.getHealth.mockResolvedValue({ status: 'healthy' });
    mockSorobanServer.getLatestLedger.mockResolvedValue({
      id: 'id-1',
      sequence: 100,
      protocolVersion: '22',
    });
    mockSorobanServer.getVersionInfo.mockResolvedValue(null);

    const res = await readResource('stellar://network/status');
    expect(res.contents).toHaveLength(1);
    expect(res.contents[0].mimeType).toBe('application/json');
    expect(JSON.parse(res.contents[0].text).latest_ledger.sequence).toBe(100);
  });

  it('reads soroban://contract/{contract_id}/spec resource', async () => {
    const cid = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    mockSorobanServer.getLedgerEntries.mockResolvedValue({
      entries: [
        {
          val: xdr.LedgerEntryData.contractData(
            new xdr.ContractDataEntry({
              ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
              contract: new Address(cid).toScAddress(),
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

    const res = await readResource(`soroban://contract/${cid}/spec`);
    const parsed = JSON.parse(res.contents[0].text);
    expect(parsed.is_stellar_asset_contract).toBe(true);
  });

  it('reads stellar://account/{account_id} resource and throws NotFoundError on unknown URI', async () => {
    const acctId = Keypair.random().publicKey();
    mockHorizonServer.loadAccount.mockResolvedValue({
      accountId: () => acctId,
      sequenceNumber: () => '1',
      subentry_count: 0,
      thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
      signers: [],
      balances: [],
    });

    const res = await readResource(`stellar://account/${acctId}`);
    expect(JSON.parse(res.contents[0].text).account_id).toBe(acctId);

    await expect(readResource('stellar://unknown/uri')).rejects.toThrow(
      NotFoundError
    );
  });

  it('supports ?network= override on resource URIs and rejects invalid networks', async () => {
    mockSorobanServer.getHealth.mockResolvedValue({ status: 'healthy' });
    mockSorobanServer.getLatestLedger.mockResolvedValue({
      id: 'id-m',
      sequence: 200,
      protocolVersion: '22',
    });
    mockSorobanServer.getVersionInfo.mockResolvedValue(null);

    const netRes = await readResource('stellar://network/status?network=mainnet');
    expect(JSON.parse(netRes.contents[0].text).network).toBe('mainnet');

    const cid = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
    mockSorobanServer.getLedgerEntries.mockResolvedValue({
      entries: [
        {
          val: xdr.LedgerEntryData.contractData(
            new xdr.ContractDataEntry({
              ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
              contract: new Address(cid).toScAddress(),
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
    const specRes = await readResource(`soroban://contract/${cid}/spec?network=mainnet`);
    expect(JSON.parse(specRes.contents[0].text).network).toBe('mainnet');

    const acctId = Keypair.random().publicKey();
    mockHorizonServer.loadAccount.mockResolvedValue({
      accountId: () => acctId,
      sequenceNumber: () => '1',
      subentry_count: 0,
      thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
      signers: [],
      balances: [],
    });
    const acctRes = await readResource(`stellar://account/${acctId}?network=mainnet`);
    expect(JSON.parse(acctRes.contents[0].text).network).toBe('mainnet');

    await expect(
      readResource('stellar://network/status?network=invalid')
    ).rejects.toThrow(ValidationError);
  });

  it('builds all 3 MCP prompts and throws NotFoundError for unknown prompt', () => {
    const debug = getPrompt('debug-failed-tx', {
      tx_hash: 'a'.repeat(64),
      error_message: 'Error(Contract, #1)',
      contract_id: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      network: 'testnet',
    });
    expect(debug.messages[0].content.text).toContain('get_transaction');

    const audit = getPrompt('audit-contract-storage', {
      contract_id: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    });
    expect(audit.messages[0].content.text).toContain('analyze_contract_storage');

    const review = getPrompt('review-xdr-safety', { xdr: 'AAAA' });
    expect(review.messages[0].content.text).toContain('inspect_xdr');

    expect(() => getPrompt('nonexistent-prompt')).toThrow(NotFoundError);
    expect(() => getPrompt('audit-contract-storage', {})).toThrow(
      ValidationError
    );
    expect(() => getPrompt('review-xdr-safety', {})).toThrow(ValidationError);
  });

  it('createMcpServer creates a configured Server instance', () => {
    const server = createMcpServer();
    expect(server).toBeDefined();
  });
});
