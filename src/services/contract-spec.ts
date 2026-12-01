import { Address, cereal, xdr } from '@stellar/stellar-sdk';

import { config, type NetworkName } from '../config.js';
import { NotFoundError, XdrDecodeError } from '../errors.js';
import { getSorobanServer } from './networks.js';

export interface SpecParam {
  name: string;
  type: string;
}

export interface SpecFunction {
  name: string;
  doc?: string;
  inputs: SpecParam[];
  outputs: string[];
}

export interface SpecStructField {
  name: string;
  type: string;
  doc?: string;
}

export interface SpecStruct {
  name: string;
  doc?: string;
  fields: SpecStructField[];
}

export interface SpecEnumCase {
  name: string;
  value: number;
  doc?: string;
}

export interface SpecEnum {
  name: string;
  doc?: string;
  cases: SpecEnumCase[];
}

export interface SpecUnionCase {
  name: string;
  types?: string[];
  doc?: string;
}

export interface SpecUnion {
  name: string;
  doc?: string;
  cases: SpecUnionCase[];
}

export interface SpecErrorCode {
  name: string;
  value: number;
  doc?: string;
}

export interface ContractSpecResult {
  contract_id: string;
  network: string;
  is_stellar_asset_contract?: boolean;
  wasm_hash?: string;
  functions: SpecFunction[];
  structs: SpecStruct[];
  enums: SpecEnum[];
  unions: SpecUnion[];
  error_codes: SpecErrorCode[];
}

const SPEC_CACHE_TTL_MS = 5 * 60_000;
const specCache = new Map<string, { expiresAt: number; value: ContractSpecResult }>();

export function _resetContractSpecCache(): void {
  specCache.clear();
}

export function formatScSpecType(t: xdr.ScSpecTypeDef): string {
  const kind = t.switch().name;
  switch (kind) {
    case 'scSpecTypeVal':
      return 'val';
    case 'scSpecTypeBool':
      return 'bool';
    case 'scSpecTypeVoid':
      return 'void';
    case 'scSpecTypeError':
      return 'error';
    case 'scSpecTypeU32':
      return 'u32';
    case 'scSpecTypeI32':
      return 'i32';
    case 'scSpecTypeU64':
      return 'u64';
    case 'scSpecTypeI64':
      return 'i64';
    case 'scSpecTypeTimepoint':
      return 'timepoint';
    case 'scSpecTypeDuration':
      return 'duration';
    case 'scSpecTypeU128':
      return 'u128';
    case 'scSpecTypeI128':
      return 'i128';
    case 'scSpecTypeU256':
      return 'u256';
    case 'scSpecTypeI256':
      return 'i256';
    case 'scSpecTypeBytes':
      return 'bytes';
    case 'scSpecTypeString':
      return 'string';
    case 'scSpecTypeSymbol':
      return 'symbol';
    case 'scSpecTypeAddress':
      return 'address';
    case 'scSpecTypeOption':
      return `Option<${formatScSpecType(t.option().valueType())}>`;
    case 'scSpecTypeResult': {
      const res = t.result();
      return `Result<${formatScSpecType(res.okType())}, ${formatScSpecType(res.errorType())}>`;
    }
    case 'scSpecTypeVec':
      return `Vec<${formatScSpecType(t.vec().elementType())}>`;
    case 'scSpecTypeMap': {
      const m = t.map();
      return `Map<${formatScSpecType(m.keyType())}, ${formatScSpecType(m.valueType())}>`;
    }
    case 'scSpecTypeTuple': {
      const elems = t.tuple().valueTypes().map(formatScSpecType);
      return `(${elems.join(', ')})`;
    }
    case 'scSpecTypeBytesN':
      return `BytesN<${t.bytesN().n()}>`;
    case 'scSpecTypeUdt':
      return t.udt().name().toString('utf8');
    default:
      return kind;
  }
}

export function parseContractSpecFromWasm(
  wasmBytes: Uint8Array
): Omit<ContractSpecResult, 'contract_id' | 'network' | 'wasm_hash'> {
  const mod = new WebAssembly.Module(Uint8Array.from(wasmBytes));
  const sections = WebAssembly.Module.customSections(mod, 'contractspecv0');

  if (sections.length === 0) {
    throw new XdrDecodeError(
      'WASM module does not contain a "contractspecv0" custom section.'
    );
  }

  const functions: SpecFunction[] = [];
  const structs: SpecStruct[] = [];
  const enums: SpecEnum[] = [];
  const unions: SpecUnion[] = [];
  const error_codes: SpecErrorCode[] = [];

  for (const section of sections) {
    const buf = Buffer.from(section);
    const reader = new cereal.XdrReader(buf);

    while (!reader.eof) {
      const entry = xdr.ScSpecEntry.read(reader as unknown as Buffer);
      const kind = entry.switch().name;

      if (kind === 'scSpecEntryFunctionV0') {
        const fn = entry.functionV0();
        const doc = fn.doc().toString('utf8');
        functions.push({
          name: fn.name().toString('utf8'),
          ...(doc ? { doc } : {}),
          inputs: fn.inputs().map((inp) => ({
            name: inp.name().toString('utf8'),
            type: formatScSpecType(inp.type()),
          })),
          outputs: fn.outputs().map(formatScSpecType),
        });
      } else if (kind === 'scSpecEntryUdtStructV0') {
        const st = entry.udtStructV0();
        const doc = st.doc().toString('utf8');
        structs.push({
          name: st.name().toString('utf8'),
          ...(doc ? { doc } : {}),
          fields: st.fields().map((f) => {
            const fDoc = f.doc().toString('utf8');
            return {
              name: f.name().toString('utf8'),
              type: formatScSpecType(f.type()),
              ...(fDoc ? { doc: fDoc } : {}),
            };
          }),
        });
      } else if (kind === 'scSpecEntryUdtUnionV0') {
        const un = entry.udtUnionV0();
        const doc = un.doc().toString('utf8');
        unions.push({
          name: un.name().toString('utf8'),
          ...(doc ? { doc } : {}),
          cases: un.cases().map((c) => {
            const cSwitch = c.switch().name;
            if (cSwitch === 'scSpecUdtUnionCaseVoidV0') {
              const vc = c.voidCase();
              const cDoc = vc.doc().toString('utf8');
              return {
                name: vc.name().toString('utf8'),
                ...(cDoc ? { doc: cDoc } : {}),
              };
            }
            const tc = c.tupleCase();
            const cDoc = tc.doc().toString('utf8');
            return {
              name: tc.name().toString('utf8'),
              types: tc.type().map(formatScSpecType),
              ...(cDoc ? { doc: cDoc } : {}),
            };
          }),
        });
      } else if (kind === 'scSpecEntryUdtEnumV0') {
        const en = entry.udtEnumV0();
        const doc = en.doc().toString('utf8');
        enums.push({
          name: en.name().toString('utf8'),
          ...(doc ? { doc } : {}),
          cases: en.cases().map((c) => {
            const cDoc = c.doc().toString('utf8');
            return {
              name: c.name().toString('utf8'),
              value: c.value(),
              ...(cDoc ? { doc: cDoc } : {}),
            };
          }),
        });
      } else if (kind === 'scSpecEntryUdtErrorEnumV0') {
        const errEnum = entry.udtErrorEnumV0();
        for (const c of errEnum.cases()) {
          const cDoc = c.doc().toString('utf8');
          error_codes.push({
            name: c.name().toString('utf8'),
            value: c.value(),
            ...(cDoc ? { doc: cDoc } : {}),
          });
        }
      }
    }
  }

  return { functions, structs, enums, unions, error_codes };
}

function getStellarAssetContractSpec(
  contractId: string,
  network: string
): ContractSpecResult {
  return {
    contract_id: contractId,
    network,
    is_stellar_asset_contract: true,
    functions: [
      { name: 'allowance', inputs: [{ name: 'from', type: 'address' }, { name: 'spender', type: 'address' }], outputs: ['i128'] },
      { name: 'approve', inputs: [{ name: 'from', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'amount', type: 'i128' }, { name: 'expiration_ledger', type: 'u32' }], outputs: ['void'] },
      { name: 'balance', inputs: [{ name: 'id', type: 'address' }], outputs: ['i128'] },
      { name: 'transfer', inputs: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'amount', type: 'i128' }], outputs: ['void'] },
      { name: 'transfer_from', inputs: [{ name: 'spender', type: 'address' }, { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'amount', type: 'i128' }], outputs: ['void'] },
      { name: 'burn', inputs: [{ name: 'from', type: 'address' }, { name: 'amount', type: 'i128' }], outputs: ['void'] },
      { name: 'burn_from', inputs: [{ name: 'spender', type: 'address' }, { name: 'from', type: 'address' }, { name: 'amount', type: 'i128' }], outputs: ['void'] },
      { name: 'decimals', inputs: [], outputs: ['u32'] },
      { name: 'name', inputs: [], outputs: ['string'] },
      { name: 'symbol', inputs: [], outputs: ['string'] },
    ],
    structs: [],
    enums: [],
    unions: [],
    error_codes: [],
  };
}

export async function fetchContractSpecFromNetwork(
  contractId: string,
  network?: NetworkName
): Promise<ContractSpecResult> {
  const net = network ?? config.stellarNetwork;
  const cacheKey = `${net}:${contractId}`;
  const cached = specCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const server = getSorobanServer(net);
  const instanceKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    })
  );

  const instanceRes = await server.getLedgerEntries(instanceKey);
  if (!instanceRes.entries || instanceRes.entries.length === 0) {
    throw new NotFoundError(
      `Contract instance not found on ${net}: ${contractId}`,
      { contract_id: contractId, network: net }
    );
  }

  const instanceData = instanceRes.entries[0].val.contractData();
  const executable = instanceData.val().instance().executable();

  if (executable.switch().name === 'contractExecutableStellarAsset') {
    const sacSpec = getStellarAssetContractSpec(contractId, net);
    specCache.set(cacheKey, {
      expiresAt: Date.now() + SPEC_CACHE_TTL_MS,
      value: sacSpec,
    });
    return sacSpec;
  }

  const wasmHash = executable.wasmHash();
  const codeKey = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: wasmHash })
  );
  const codeRes = await server.getLedgerEntries(codeKey);
  if (!codeRes.entries || codeRes.entries.length === 0) {
    throw new NotFoundError(
      `Contract WASM code not found on ${net} for hash ${Buffer.from(wasmHash).toString('hex')}`,
      { contract_id: contractId, network: net }
    );
  }

  const wasmBytes = codeRes.entries[0].val.contractCode().code();
  const parsed = parseContractSpecFromWasm(wasmBytes);

  const result: ContractSpecResult = {
    contract_id: contractId,
    network: net,
    wasm_hash: Buffer.from(wasmHash).toString('hex'),
    ...parsed,
  };

  specCache.set(cacheKey, {
    expiresAt: Date.now() + SPEC_CACHE_TTL_MS,
    value: result,
  });

  return result;
}
