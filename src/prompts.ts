import { NotFoundError, ValidationError } from './errors.js';

export interface PromptDefinition {
  name: string;
  description: string;
  arguments: Array<{
    name: string;
    description: string;
    required: boolean;
  }>;
}

export const PROMPTS: PromptDefinition[] = [
  {
    name: 'debug-failed-tx',
    description:
      'Step-by-step workflow to diagnose a failed Stellar/Soroban transaction using get_transaction, diagnose_soroban_error, and simulate_transaction.',
    arguments: [
      {
        name: 'tx_hash',
        description: '64-char hex transaction hash (if already submitted)',
        required: false,
      },
      {
        name: 'error_message',
        description: 'Raw Soroban error string (if available)',
        required: false,
      },
      {
        name: 'contract_id',
        description: 'Soroban contract ID (C...) involved in the call',
        required: false,
      },
      {
        name: 'network',
        description: 'Target network (testnet, mainnet, futurenet, local)',
        required: false,
      },
    ],
  },
  {
    name: 'audit-contract-storage',
    description:
      'Audit a Soroban contract instance storage, TTL health, and rent optimization opportunities.',
    arguments: [
      {
        name: 'contract_id',
        description: 'Soroban contract ID (C...) to audit',
        required: true,
      },
      {
        name: 'network',
        description: 'Target network (testnet, mainnet, futurenet, local)',
        required: false,
      },
    ],
  },
  {
    name: 'review-xdr-safety',
    description:
      'Inspect an unsigned or signed TransactionEnvelope XDR for security risks and simulate it before signing/submitting.',
    arguments: [
      {
        name: 'xdr',
        description: 'Base64-encoded TransactionEnvelope XDR',
        required: true,
      },
      {
        name: 'network',
        description: 'Target network (testnet, mainnet, futurenet, local)',
        required: false,
      },
    ],
  },
];

export function getPrompt(
  name: string,
  args: Record<string, string> = {}
): {
  description: string;
  messages: Array<{
    role: 'user';
    content: { type: 'text'; text: string };
  }>;
} {
  const prompt = PROMPTS.find((p) => p.name === name);
  if (!prompt) {
    throw new NotFoundError(`Unknown prompt: ${name}`, { name });
  }

  for (const arg of prompt.arguments) {
    if (arg.required && !args[arg.name]?.trim()) {
      throw new ValidationError(
        `Missing required prompt argument: ${arg.name}`,
        { prompt: name, argument: arg.name }
      );
    }
  }

  const netNote = args.network ? ` on network "${args.network}"` : '';

  if (name === 'debug-failed-tx') {
    const parts = [
      `Diagnose a failed Stellar/Soroban transaction${netNote}.`,
      args.tx_hash ? `1. Call \`get_transaction\` with tx_hash="${args.tx_hash}".` : null,
      args.error_message
        ? `2. Call \`diagnose_soroban_error\` with error_message=${JSON.stringify(args.error_message)}${
            args.contract_id ? ` and contract_id="${args.contract_id}"` : ''
          }.`
        : null,
      args.contract_id
        ? `3. Call \`fetch_contract_spec\` for "${args.contract_id}" and \`get_contract_events\` if needed to inspect state and emitted events.`
        : null,
      'Summarize the exact root cause, affected storage/auth/budget constraint, and concrete fix.',
    ].filter(Boolean);

    return {
      description: prompt.description,
      messages: [
        { role: 'user', content: { type: 'text', text: parts.join('\n') } },
      ],
    };
  }

  if (name === 'audit-contract-storage') {
    const text = [
      `Audit Soroban contract "${args.contract_id ?? '<contract_id>'}"${netNote}:`,
      `1. Call \`fetch_contract_spec\` for "${args.contract_id ?? '<contract_id>'}".`,
      `2. Call \`analyze_contract_storage\` for "${args.contract_id ?? '<contract_id>'}".`,
      'Report entry byte sizes, remaining TTL in ledgers & days, any expired/expiring entries, and concrete storage layout recommendations.',
    ].join('\n');

    return {
      description: prompt.description,
      messages: [{ role: 'user', content: { type: 'text', text } }],
    };
  }

  const text = [
    `Perform a pre-signing safety review of this TransactionEnvelope XDR${netNote}:`,
    `1. Call \`inspect_xdr\` with the provided XDR to check for high-risk operations (account merge, signer/threshold changes, clawbacks, excessive fees).`,
    `2. Call \`simulate_transaction\` with the provided XDR to verify execution outcome, auth requirements, footprint, and resource fees.`,
    `XDR: ${args.xdr ?? '<xdr>'}`,
  ].join('\n');

  return {
    description: prompt.description,
    messages: [{ role: 'user', content: { type: 'text', text } }],
  };
}
