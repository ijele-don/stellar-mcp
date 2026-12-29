import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { xdr } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockGetLedgerEntries = vi.fn();

vi.mock('../src/services/networks.js', () => ({
  resolveNetworkConfig: (network?: string) => ({
    network: network ?? 'testnet',
    networkPassphrase: 'Test SDF Network ; September 2015',
  }),
  getSorobanServer: () => ({
    getLedgerEntries: mockGetLedgerEntries,
  }),
}));

import {
  MAX_SOROBAN_WASM_BYTES,
  diffContractSpecs,
  readLocalContractWasm,
} from '../src/services/contract-diff.js';
import { _resetContractSpecCache } from '../src/services/contract-spec.js';
import { compareContractWasm } from '../src/tools/compare_contract_wasm.js';

function encodeLeb128(value: number): number[] {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    bytes.push(b);
  } while (v !== 0);
  return bytes;
}

function buildMinimalWasm(entries: xdr.ScSpecEntry[]): Uint8Array {
  const payload = Buffer.concat(entries.map((e) => e.toXDR('raw')));
  const nameBytes = Buffer.from('contractspecv0', 'utf8');
  const sectionBody = Buffer.concat([
    Buffer.from(encodeLeb128(nameBytes.length)),
    nameBytes,
    payload,
  ]);
  return Buffer.concat([
    Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    Buffer.from([0x00]),
    Buffer.from(encodeLeb128(sectionBody.length)),
    sectionBody,
  ]);
}

function makeFnEntry(
  name: string,
  inputs: Array<[string, xdr.ScSpecTypeDef]>,
  output: xdr.ScSpecTypeDef
): xdr.ScSpecEntry {
  return xdr.ScSpecEntry.scSpecEntryFunctionV0(
    new xdr.ScSpecFunctionV0({
      doc: '',
      name,
      inputs: inputs.map(
        ([argName, argType]) =>
          new xdr.ScSpecFunctionInputV0({
            doc: '',
            name: argName,
            type: argType,
          })
      ),
      outputs: [output],
    })
  );
}

describe('contract-diff and compareContractWasm', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.clearAllMocks();
    _resetContractSpecCache();
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function writeTempWasm(name: string, bytes: Uint8Array): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'stellar-mcp-diff-'));
    tempDirs.push(dir);
    const filePath = join(dir, name);
    await writeFile(filePath, bytes);
    return filePath;
  }

  it('reports identical WASMs with no breaking changes', async () => {
    const wasm = buildMinimalWasm([
      makeFnEntry(
        'balance',
        [['id', xdr.ScSpecTypeDef.scSpecTypeAddress()]],
        xdr.ScSpecTypeDef.scSpecTypeI128()
      ),
    ]);

    const p1 = await writeTempWasm('a.wasm', wasm);
    const p2 = await writeTempWasm('b.wasm', wasm);

    const res = await compareContractWasm({
      wasm_path: p1,
      baseline_wasm_path: p2,
    });

    expect(res.wasm_identical).toBe(true);
    expect(res.has_breaking_changes).toBe(false);
    expect(res.size_diff.delta_bytes).toBe(0);
    expect(res.size_diff.exceeds_limit).toBe(false);
  });

  it('detects breaking vs non-breaking ABI changes across functions, structs, enums, and errors', async () => {
    const baselineWasm = buildMinimalWasm([
      makeFnEntry(
        'transfer',
        [
          ['to', xdr.ScSpecTypeDef.scSpecTypeAddress()],
          ['amount', xdr.ScSpecTypeDef.scSpecTypeI128()],
        ],
        xdr.ScSpecTypeDef.scSpecTypeVoid()
      ),
      makeFnEntry('legacy_fn', [], xdr.ScSpecTypeDef.scSpecTypeU32()),
      xdr.ScSpecEntry.scSpecEntryUdtErrorEnumV0(
        new xdr.ScSpecUdtErrorEnumV0({
          doc: '',
          lib: '',
          name: 'Error',
          cases: [
            new xdr.ScSpecUdtErrorEnumCaseV0({
              doc: '',
              name: 'Unauthorized',
              value: 1,
            }),
          ],
        })
      ),
    ]);

    const localWasm = buildMinimalWasm([
      makeFnEntry(
        'transfer',
        [
          ['to', xdr.ScSpecTypeDef.scSpecTypeAddress()],
          ['amount', xdr.ScSpecTypeDef.scSpecTypeU64()], // breaking type change
        ],
        xdr.ScSpecTypeDef.scSpecTypeVoid()
      ),
      makeFnEntry('new_helper', [], xdr.ScSpecTypeDef.scSpecTypeBool()), // non-breaking addition
      xdr.ScSpecEntry.scSpecEntryUdtErrorEnumV0(
        new xdr.ScSpecUdtErrorEnumV0({
          doc: '',
          lib: '',
          name: 'Error',
          cases: [
            new xdr.ScSpecUdtErrorEnumCaseV0({
              doc: '',
              name: 'Unauthorized',
              value: 99, // breaking error code change
            }),
          ],
        })
      ),
    ]);

    const basePath = await writeTempWasm('base.wasm', baselineWasm);
    const localPath = await writeTempWasm('local.wasm', localWasm);

    const localArt = await readLocalContractWasm(localPath);
    const baseArt = await readLocalContractWasm(basePath);

    const diff = diffContractSpecs(localArt, {
      label: 'baseline',
      wasm_hash: baseArt.wasm_hash,
      wasm_size_bytes: baseArt.wasm_size_bytes,
      spec: baseArt.spec,
    });

    expect(diff.wasm_identical).toBe(false);
    expect(diff.has_breaking_changes).toBe(true);
    expect(diff.functions.added.map((f) => f.name)).toEqual(['new_helper']);
    expect(diff.functions.removed.map((f) => f.name)).toEqual(['legacy_fn']);
    expect(diff.functions.changed[0].breaking).toBe(true);
    expect(diff.error_codes.changed[0].breaking).toBe(true);
    expect(diff.size_diff.max_soroban_wasm_bytes).toBe(MAX_SOROBAN_WASM_BYTES);
  });

  it('compares local WASM against a deployed contract via mocked RPC', async () => {
    const wasm = buildMinimalWasm([
      makeFnEntry('ping', [], xdr.ScSpecTypeDef.scSpecTypeBool()),
    ]);
    const localPath = await writeTempWasm('deployed.wasm', wasm);
    const wasmHash = Buffer.alloc(32, 0x22);
    const contractId =
      'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';

    mockGetLedgerEntries
      .mockResolvedValueOnce({
        entries: [
          {
            val: xdr.LedgerEntryData.contractData(
              new xdr.ContractDataEntry({
                ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
                contract: xdr.ScAddress.scAddressTypeContract(
                  xdr.ContractId.fromXDR(Buffer.alloc(32, 0), 'raw')
                ),
                key: xdr.ScVal.scvLedgerKeyContractInstance(),
                durability: xdr.ContractDataDurability.persistent,
                val: xdr.ScVal.scvContractInstance(
                  new xdr.ScContractInstance({
                    executable:
                      xdr.ContractExecutable.contractExecutableWasm(wasmHash),
                    storage: [],
                  })
                ),
              })
            ),
          },
        ],
      })
      .mockResolvedValueOnce({
        entries: [
          {
            val: xdr.LedgerEntryData.contractCode(
              new xdr.ContractCodeEntry({
                ext: xdr.ExtensionPoint.fromXdrObject({ v: 0 }),
                hash: wasmHash,
                code: Buffer.from(wasm),
              })
            ),
          },
        ],
      });

    const res = await compareContractWasm({
      wasm_path: localPath,
      contract_id: contractId,
      network: 'testnet',
    });

    expect(res.target_type).toBe('deployed_contract');
    expect(res.has_breaking_changes).toBe(false);
    expect(res.size_diff.delta_bytes).toBe(0);
  });
});
