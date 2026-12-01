import { xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { parseContractSpecFromWasm } from '../src/services/contract-spec.js';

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

function buildMinimalWasmWithCustomSection(
  sectionName: string,
  payload: Uint8Array
): Uint8Array {
  const nameBytes = Buffer.from(sectionName, 'utf8');
  const sectionBody = Buffer.concat([
    Buffer.from(encodeLeb128(nameBytes.length)),
    nameBytes,
    Buffer.from(payload),
  ]);

  return Buffer.concat([
    Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), // WASM magic + v1
    Buffer.from([0x00]), // Custom section ID = 0
    Buffer.from(encodeLeb128(sectionBody.length)),
    sectionBody,
  ]);
}

describe('contract-spec WASM parser', () => {
  it('extracts function and error enum entries from contractspecv0 custom section', () => {
    const fnEntry = xdr.ScSpecEntry.scSpecEntryFunctionV0(
      new xdr.ScSpecFunctionV0({
        doc: 'Transfer tokens between accounts',
        name: 'transfer',
        inputs: [
          new xdr.ScSpecFunctionInputV0({
            doc: '',
            name: 'to',
            type: xdr.ScSpecTypeDef.scSpecTypeAddress(),
          }),
          new xdr.ScSpecFunctionInputV0({
            doc: '',
            name: 'amount',
            type: xdr.ScSpecTypeDef.scSpecTypeI128(),
          }),
        ],
        outputs: [xdr.ScSpecTypeDef.scSpecTypeVoid()],
      })
    );

    const errEntry = xdr.ScSpecEntry.scSpecEntryUdtErrorEnumV0(
      new xdr.ScSpecUdtErrorEnumV0({
        doc: 'Contract errors',
        lib: '',
        name: 'ContractError',
        cases: [
          new xdr.ScSpecUdtErrorEnumCaseV0({
            doc: 'Caller is not authorized',
            name: 'Unauthorized',
            value: 1,
          }),
          new xdr.ScSpecUdtErrorEnumCaseV0({
            doc: 'Balance too low',
            name: 'InsufficientBalance',
            value: 2,
          }),
        ],
      })
    );

    const sectionPayload = Buffer.concat([
      fnEntry.toXDR('raw'),
      errEntry.toXDR('raw'),
    ]);

    const wasm = buildMinimalWasmWithCustomSection(
      'contractspecv0',
      sectionPayload
    );
    const spec = parseContractSpecFromWasm(wasm);

    expect(spec.functions).toHaveLength(1);
    expect(spec.functions[0]).toEqual({
      name: 'transfer',
      doc: 'Transfer tokens between accounts',
      inputs: [
        { name: 'to', type: 'address' },
        { name: 'amount', type: 'i128' },
      ],
      outputs: ['void'],
    });

    expect(spec.error_codes).toEqual([
      { name: 'Unauthorized', value: 1, doc: 'Caller is not authorized' },
      { name: 'InsufficientBalance', value: 2, doc: 'Balance too low' },
    ]);
  });
});
