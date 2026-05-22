import type { Tool } from '@modelcontextprotocol/sdk/types.js';

export type ManifestIdentityStatus = 'unregistered' | 'registered';

export interface ManifestIdentity {
    status: ManifestIdentityStatus;
    client_id?: string;
    email?: string;
}

export type ManifestOutputKind =
    | 'tool-result'
    | 'json'
    | 'text'
    | 'info'
    | 'void';

export interface ManifestCommandOutput {
    kind: ManifestOutputKind;
    schema?: Record<string, unknown>;
}

export type ManifestCommandKind = 'mcp-tool' | 'cli-builtin';

export interface ManifestCommand {
    name: string;
    kind: ManifestCommandKind;
    description: string;
    input_schema: Record<string, unknown>;
    output: ManifestCommandOutput;
}

export interface ManifestGlobal {
    name: string;
    type: 'boolean' | 'string';
    description: string;
}

export interface Manifest {
    manifest_version: 1;
    cli_version: string;
    mcp_url: string;
    identity: ManifestIdentity;
    globals: ManifestGlobal[];
    commands: ManifestCommand[];
}

export interface BuildManifestArgs {
    tools: Tool[];
    identity: ManifestIdentity;
    mcpUrl: string;
    cliVersion: string;
}

const EMPTY_INPUT_SCHEMA = {
    type: 'object',
    properties: {},
    additionalProperties: false,
} as const;

const GLOBALS: ManifestGlobal[] = [
    {
        name: '--json',
        type: 'boolean',
        description:
            'Emit machine-readable JSON; non-result messages go to stderr.',
    },
];

const WHOAMI_OUTPUT_SCHEMA = {
    type: 'object',
    properties: {
        identity: { type: 'string', enum: ['unregistered', 'registered'] },
        email: { type: 'string' },
        client_id: { type: 'string' },
    },
    required: ['identity'],
    additionalProperties: false,
} as const;

function buildBuiltinCommands(identity: ManifestIdentity): ManifestCommand[] {
    const registered = identity.status === 'registered';

    const commands: ManifestCommand[] = [
        {
            name: 'init',
            kind: 'cli-builtin',
            description: 'Set up the CLI: register with OpenClaw.',
            input_schema: {
                type: 'object',
                properties: {
                    openclaw: {
                        type: 'boolean',
                        description:
                            'Force OpenClaw integration even if not auto-detected',
                    },
                },
                additionalProperties: false,
            },
            output: { kind: 'info' },
        },
        {
            name: 'llm-context',
            kind: 'cli-builtin',
            description:
                'Emit MCP tools reference as Markdown (for CLAUDE.md, Cursor rules, Copilot instructions).',
            input_schema: {
                type: 'object',
                properties: {
                    output: {
                        type: 'string',
                        description:
                            'Write Markdown to a file instead of stdout',
                    },
                },
                additionalProperties: false,
            },
            output: { kind: 'text' },
        },
        {
            name: 'manifest',
            kind: 'cli-builtin',
            description:
                'Emit a JSON manifest describing all commands and their schemas.',
            input_schema: {
                type: 'object',
                properties: {
                    output: {
                        type: 'string',
                        description: 'Write JSON to a file instead of stdout',
                    },
                },
                additionalProperties: false,
            },
            output: { kind: 'json', schema: { $ref: '#' } },
        },
        {
            name: 'whoami',
            kind: 'cli-builtin',
            description: 'Show the current CLI identity.',
            input_schema: { ...EMPTY_INPUT_SCHEMA },
            output: { kind: 'json', schema: { ...WHOAMI_OUTPUT_SCHEMA } },
        },
        {
            name: 'reset',
            kind: 'cli-builtin',
            description:
                'Clear all local state (rotates client_id and revokes any active session).',
            input_schema: { ...EMPTY_INPUT_SCHEMA },
            output: { kind: 'info' },
        },
    ];

    if (!registered) {
        commands.push(
            {
                name: 'login',
                kind: 'cli-builtin',
                description: 'Send a verification code to your email.',
                input_schema: {
                    type: 'object',
                    properties: {
                        email: {
                            type: 'string',
                            format: 'email',
                            description:
                                'Email to send the verification code to',
                        },
                    },
                    required: ['email'],
                    additionalProperties: false,
                },
                output: { kind: 'info' },
            },
            {
                name: 'verify',
                kind: 'cli-builtin',
                description:
                    'Verify your email code and optionally provide OTP.',
                input_schema: {
                    type: 'object',
                    properties: {
                        email: {
                            type: 'string',
                            format: 'email',
                            description:
                                'Email used during login (optional; uses pending login if omitted)',
                        },
                        code: {
                            type: 'string',
                            description:
                                'Email verification code sent during login.',
                        },
                        otp: {
                            type: 'string',
                            description:
                                'Optional OTP/TOTP code if your account requires a second factor.',
                        },
                    },
                    required: ['code'],
                    additionalProperties: false,
                },
                output: { kind: 'info' },
            }
        );
    } else {
        commands.push({
            name: 'logout',
            kind: 'cli-builtin',
            description: 'Revoke the session and sign out (keeps client_id).',
            input_schema: { ...EMPTY_INPUT_SCHEMA },
            output: { kind: 'info' },
        });
    }

    return commands;
}

function toolToCommand(tool: Tool): ManifestCommand {
    return {
        name: tool.name,
        kind: 'mcp-tool',
        description: tool.description?.trim() ?? '',
        input_schema:
            (tool.inputSchema as Record<string, unknown>) ?? EMPTY_INPUT_SCHEMA,
        output: { kind: 'tool-result' },
    };
}

export function buildManifest(args: BuildManifestArgs): Manifest {
    const commands = [
        ...buildBuiltinCommands(args.identity),
        ...args.tools.map(toolToCommand),
    ].sort((a, b) => a.name.localeCompare(b.name));

    return {
        manifest_version: 1,
        cli_version: args.cliVersion,
        mcp_url: args.mcpUrl,
        identity: { ...args.identity },
        globals: GLOBALS,
        commands,
    };
}
