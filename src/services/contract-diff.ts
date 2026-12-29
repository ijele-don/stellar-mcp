import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { NotFoundError, ValidationError } from '../errors.js';
import {
  type SpecEnum,
  type SpecErrorCode,
  type SpecFunction,
  type SpecStruct,
  type SpecUnion,
  parseContractSpecFromWasm,
} from './contract-spec.js';

export const MAX_SOROBAN_WASM_BYTES = 65_536;
const NEAR_LIMIT_RATIO = 0.85;

export interface ParsedContractSpec {
  functions: SpecFunction[];
  structs: SpecStruct[];
  enums: SpecEnum[];
  unions: SpecUnion[];
  error_codes: SpecErrorCode[];
}

export interface LocalWasmArtifact {
  wasm_path: string;
  wasm_hash: string;
  wasm_size_bytes: number;
  spec: ParsedContractSpec;
}

export interface BaselineContractSpec {
  label: string;
  wasm_hash?: string;
  wasm_size_bytes?: number;
  spec: ParsedContractSpec;
}

export interface FunctionChange {
  name: string;
  breaking: boolean;
  reasons: string[];
  local: SpecFunction;
  baseline: SpecFunction;
}

export interface TypeChange<T> {
  name: string;
  breaking: boolean;
  reasons: string[];
  local: T;
  baseline: T;
}

export interface ContractDiffReport {
  wasm_identical: boolean;
  local_wasm_hash: string;
  baseline_wasm_hash?: string;
  size_diff: {
    local_bytes: number;
    baseline_bytes: number | null;
    delta_bytes: number | null;
    delta_percent: number | null;
    max_soroban_wasm_bytes: number;
    exceeds_limit: boolean;
    near_limit: boolean;
  };
  has_breaking_changes: boolean;
  breaking_changes: string[];
  functions: {
    added: SpecFunction[];
    removed: SpecFunction[];
    changed: FunctionChange[];
  };
  structs: {
    added: SpecStruct[];
    removed: SpecStruct[];
    changed: TypeChange<SpecStruct>[];
  };
  enums: {
    added: SpecEnum[];
    removed: SpecEnum[];
    changed: TypeChange<SpecEnum>[];
  };
  unions: {
    added: SpecUnion[];
    removed: SpecUnion[];
    changed: TypeChange<SpecUnion>[];
  };
  error_codes: {
    added: SpecErrorCode[];
    removed: SpecErrorCode[];
    changed: TypeChange<SpecErrorCode>[];
  };
  summary: string;
}

export async function readLocalContractWasm(
  wasmPath: string
): Promise<LocalWasmArtifact> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(wasmPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new NotFoundError(`Local WASM file not found: ${wasmPath}`, {
        wasm_path: wasmPath,
      });
    }
    throw new ValidationError(
      `Failed to read local WASM file "${wasmPath}": ${(err as Error).message}`,
      { wasm_path: wasmPath }
    );
  }

  if (bytes.length === 0) {
    throw new ValidationError(`Local WASM file is empty: ${wasmPath}`, {
      wasm_path: wasmPath,
    });
  }

  const wasm_hash = createHash('sha256').update(bytes).digest('hex');
  const spec = parseContractSpecFromWasm(bytes);

  return {
    wasm_path: wasmPath,
    wasm_hash,
    wasm_size_bytes: bytes.length,
    spec,
  };
}

function diffFunctions(
  localFns: SpecFunction[],
  baseFns: SpecFunction[],
  breakingChanges: string[]
): ContractDiffReport['functions'] {
  const localMap = new Map(localFns.map((f) => [f.name, f]));
  const baseMap = new Map(baseFns.map((f) => [f.name, f]));

  const added: SpecFunction[] = [];
  const removed: SpecFunction[] = [];
  const changed: FunctionChange[] = [];

  for (const fn of localFns) {
    const base = baseMap.get(fn.name);
    if (!base) {
      added.push(fn);
      continue;
    }

    const reasons: string[] = [];
    let breaking = false;

    if (fn.inputs.length !== base.inputs.length) {
      breaking = true;
      reasons.push(
        `input count changed from ${base.inputs.length} to ${fn.inputs.length}`
      );
    } else {
      for (let i = 0; i < fn.inputs.length; i += 1) {
        if (fn.inputs[i].type !== base.inputs[i].type) {
          breaking = true;
          reasons.push(
            `arg[${i}] "${fn.inputs[i].name}" type changed from ${base.inputs[i].type} to ${fn.inputs[i].type}`
          );
        } else if (fn.inputs[i].name !== base.inputs[i].name) {
          reasons.push(
            `arg[${i}] renamed from "${base.inputs[i].name}" to "${fn.inputs[i].name}"`
          );
        }
      }
    }

    if (
      fn.outputs.length !== base.outputs.length ||
      fn.outputs.some((out, i) => out !== base.outputs[i])
    ) {
      breaking = true;
      reasons.push(
        `output type(s) changed from [${base.outputs.join(', ')}] to [${fn.outputs.join(', ')}]`
      );
    }

    if (reasons.length > 0) {
      changed.push({ name: fn.name, breaking, reasons, local: fn, baseline: base });
      if (breaking) {
        breakingChanges.push(`Function "${fn.name}": ${reasons.join('; ')}`);
      }
    }
  }

  for (const base of baseFns) {
    if (!localMap.has(base.name)) {
      removed.push(base);
      breakingChanges.push(`Function "${base.name}" was removed`);
    }
  }

  return { added, removed, changed };
}

function diffStructs(
  localStructs: SpecStruct[],
  baseStructs: SpecStruct[],
  breakingChanges: string[]
): ContractDiffReport['structs'] {
  const localMap = new Map(localStructs.map((s) => [s.name, s]));
  const baseMap = new Map(baseStructs.map((s) => [s.name, s]));

  const added: SpecStruct[] = [];
  const removed: SpecStruct[] = [];
  const changed: TypeChange<SpecStruct>[] = [];

  for (const st of localStructs) {
    const base = baseMap.get(st.name);
    if (!base) {
      added.push(st);
      continue;
    }

    const reasons: string[] = [];
    let breaking = false;
    const localFields = new Map(st.fields.map((f) => [f.name, f.type]));
    const baseFields = new Map(base.fields.map((f) => [f.name, f.type]));

    for (const [name, baseType] of baseFields) {
      const localType = localFields.get(name);
      if (!localType) {
        breaking = true;
        reasons.push(`field "${name}" removed`);
      } else if (localType !== baseType) {
        breaking = true;
        reasons.push(`field "${name}" type changed from ${baseType} to ${localType}`);
      }
    }

    for (const [name, localType] of localFields) {
      if (!baseFields.has(name)) {
        breaking = true;
        reasons.push(`field "${name}" (${localType}) added`);
      }
    }

    if (reasons.length > 0) {
      changed.push({ name: st.name, breaking, reasons, local: st, baseline: base });
      if (breaking) {
        breakingChanges.push(`Struct "${st.name}": ${reasons.join('; ')}`);
      }
    }
  }

  for (const base of baseStructs) {
    if (!localMap.has(base.name)) {
      removed.push(base);
      breakingChanges.push(`Struct "${base.name}" was removed`);
    }
  }

  return { added, removed, changed };
}

function diffEnums(
  localEnums: SpecEnum[],
  baseEnums: SpecEnum[],
  breakingChanges: string[]
): ContractDiffReport['enums'] {
  const localMap = new Map(localEnums.map((e) => [e.name, e]));
  const baseMap = new Map(baseEnums.map((e) => [e.name, e]));

  const added: SpecEnum[] = [];
  const removed: SpecEnum[] = [];
  const changed: TypeChange<SpecEnum>[] = [];

  for (const en of localEnums) {
    const base = baseMap.get(en.name);
    if (!base) {
      added.push(en);
      continue;
    }

    const reasons: string[] = [];
    let breaking = false;
    const localCases = new Map(en.cases.map((c) => [c.name, c.value]));
    const baseCases = new Map(base.cases.map((c) => [c.name, c.value]));

    for (const [name, baseVal] of baseCases) {
      const localVal = localCases.get(name);
      if (localVal === undefined) {
        breaking = true;
        reasons.push(`case "${name}" removed`);
      } else if (localVal !== baseVal) {
        breaking = true;
        reasons.push(`case "${name}" value changed from ${baseVal} to ${localVal}`);
      }
    }

    for (const [name, localVal] of localCases) {
      if (!baseCases.has(name)) {
        reasons.push(`case "${name}" (${localVal}) added`);
      }
    }

    if (reasons.length > 0) {
      changed.push({ name: en.name, breaking, reasons, local: en, baseline: base });
      if (breaking) {
        breakingChanges.push(`Enum "${en.name}": ${reasons.join('; ')}`);
      }
    }
  }

  for (const base of baseEnums) {
    if (!localMap.has(base.name)) {
      removed.push(base);
      breakingChanges.push(`Enum "${base.name}" was removed`);
    }
  }

  return { added, removed, changed };
}

function diffUnions(
  localUnions: SpecUnion[],
  baseUnions: SpecUnion[],
  breakingChanges: string[]
): ContractDiffReport['unions'] {
  const localMap = new Map(localUnions.map((u) => [u.name, u]));
  const baseMap = new Map(baseUnions.map((u) => [u.name, u]));

  const added: SpecUnion[] = [];
  const removed: SpecUnion[] = [];
  const changed: TypeChange<SpecUnion>[] = [];

  for (const un of localUnions) {
    const base = baseMap.get(un.name);
    if (!base) {
      added.push(un);
      continue;
    }

    const reasons: string[] = [];
    let breaking = false;
    const localCases = new Map(un.cases.map((c) => [c.name, c.types ?? []]));
    const baseCases = new Map(base.cases.map((c) => [c.name, c.types ?? []]));

    for (const [name, baseTypes] of baseCases) {
      const localTypes = localCases.get(name);
      if (!localTypes) {
        breaking = true;
        reasons.push(`variant "${name}" removed`);
      } else if (
        localTypes.length !== baseTypes.length ||
        localTypes.some((t, i) => t !== baseTypes[i])
      ) {
        breaking = true;
        reasons.push(
          `variant "${name}" payload changed from (${baseTypes.join(', ')}) to (${localTypes.join(', ')})`
        );
      }
    }

    for (const [name, localTypes] of localCases) {
      if (!baseCases.has(name)) {
        reasons.push(
          `variant "${name}" (${localTypes.join(', ') || 'void'}) added`
        );
      }
    }

    if (reasons.length > 0) {
      changed.push({ name: un.name, breaking, reasons, local: un, baseline: base });
      if (breaking) {
        breakingChanges.push(`Union "${un.name}": ${reasons.join('; ')}`);
      }
    }
  }

  for (const base of baseUnions) {
    if (!localMap.has(base.name)) {
      removed.push(base);
      breakingChanges.push(`Union "${base.name}" was removed`);
    }
  }

  return { added, removed, changed };
}

function diffErrorCodes(
  localCodes: SpecErrorCode[],
  baseCodes: SpecErrorCode[],
  breakingChanges: string[]
): ContractDiffReport['error_codes'] {
  const localMap = new Map(localCodes.map((e) => [e.name, e]));
  const baseMap = new Map(baseCodes.map((e) => [e.name, e]));

  const added: SpecErrorCode[] = [];
  const removed: SpecErrorCode[] = [];
  const changed: TypeChange<SpecErrorCode>[] = [];

  for (const err of localCodes) {
    const base = baseMap.get(err.name);
    if (!base) {
      added.push(err);
      continue;
    }

    if (err.value !== base.value) {
      const reason = `error code value changed from #${base.value} to #${err.value}`;
      changed.push({
        name: err.name,
        breaking: true,
        reasons: [reason],
        local: err,
        baseline: base,
      });
      breakingChanges.push(`Error "${err.name}": ${reason}`);
    }
  }

  for (const base of baseCodes) {
    if (!localMap.has(base.name)) {
      removed.push(base);
      breakingChanges.push(`Error "${base.name}" (#${base.value}) was removed`);
    }
  }

  return { added, removed, changed };
}

export function diffContractSpecs(
  local: LocalWasmArtifact,
  baseline: BaselineContractSpec
): ContractDiffReport {
  const breakingChanges: string[] = [];

  const functions = diffFunctions(
    local.spec.functions,
    baseline.spec.functions,
    breakingChanges
  );
  const structs = diffStructs(
    local.spec.structs,
    baseline.spec.structs,
    breakingChanges
  );
  const enums = diffEnums(
    local.spec.enums,
    baseline.spec.enums,
    breakingChanges
  );
  const unions = diffUnions(
    local.spec.unions,
    baseline.spec.unions,
    breakingChanges
  );
  const error_codes = diffErrorCodes(
    local.spec.error_codes,
    baseline.spec.error_codes,
    breakingChanges
  );

  const baselineBytes = baseline.wasm_size_bytes ?? null;
  const deltaBytes =
    baselineBytes !== null ? local.wasm_size_bytes - baselineBytes : null;
  const deltaPercent =
    baselineBytes !== null && baselineBytes > 0 && deltaBytes !== null
      ? Number(((deltaBytes / baselineBytes) * 100).toFixed(2))
      : null;

  const wasmIdentical =
    baseline.wasm_hash !== undefined && local.wasm_hash === baseline.wasm_hash;
  const exceedsLimit = local.wasm_size_bytes > MAX_SOROBAN_WASM_BYTES;
  const nearLimit =
    !exceedsLimit &&
    local.wasm_size_bytes >= Math.floor(MAX_SOROBAN_WASM_BYTES * NEAR_LIMIT_RATIO);

  const hasBreaking = breakingChanges.length > 0;
  const parts: string[] = [];
  if (wasmIdentical) {
    parts.push('WASM bytecode is identical to baseline.');
  } else {
    parts.push(
      `Local WASM (${local.wasm_size_bytes} bytes) differs from ${baseline.label}${baselineBytes !== null ? ` (${baselineBytes} bytes, delta ${deltaBytes! >= 0 ? '+' : ''}${deltaBytes} bytes)` : ''}.`
    );
  }
  if (hasBreaking) {
    parts.push(`${breakingChanges.length} breaking ABI change(s) detected.`);
  } else {
    parts.push('No breaking ABI changes detected.');
  }
  if (exceedsLimit) {
    parts.push(
      `WARNING: Local WASM exceeds Soroban ${MAX_SOROBAN_WASM_BYTES}-byte limit.`
    );
  }

  return {
    wasm_identical: wasmIdentical,
    local_wasm_hash: local.wasm_hash,
    ...(baseline.wasm_hash ? { baseline_wasm_hash: baseline.wasm_hash } : {}),
    size_diff: {
      local_bytes: local.wasm_size_bytes,
      baseline_bytes: baselineBytes,
      delta_bytes: deltaBytes,
      delta_percent: deltaPercent,
      max_soroban_wasm_bytes: MAX_SOROBAN_WASM_BYTES,
      exceeds_limit: exceedsLimit,
      near_limit: nearLimit,
    },
    has_breaking_changes: hasBreaking,
    breaking_changes: breakingChanges,
    functions,
    structs,
    enums,
    unions,
    error_codes,
    summary: parts.join(' '),
  };
}
