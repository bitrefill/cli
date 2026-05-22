import { describe, expect, it } from 'vitest';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { buildManifest } from './manifest.js';

const sampleTool: Tool = {
    name: 'search-products',
    description: 'Search products.',
    inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
    },
};

describe('buildManifest', () => {
    it('emits the envelope with manifest_version 1', () => {
        const m = buildManifest({
            tools: [],
            identity: { status: 'unregistered' },
            mcpUrl: 'https://api.bitrefill.com/mcp',
            cliVersion: '1.2.3',
        });
        expect(m.manifest_version).toBe(1);
        expect(m.cli_version).toBe('1.2.3');
        expect(m.mcp_url).toBe('https://api.bitrefill.com/mcp');
        expect(m.globals.map((g) => g.name)).toContain('--json');
    });

    it('passes MCP tool input schemas through verbatim', () => {
        const m = buildManifest({
            tools: [sampleTool],
            identity: { status: 'unregistered' },
            mcpUrl: 'x',
            cliVersion: 'x',
        });
        const tool = m.commands.find((c) => c.name === 'search-products');
        expect(tool?.kind).toBe('mcp-tool');
        expect(tool?.input_schema).toEqual(sampleTool.inputSchema);
        expect(tool?.output.kind).toBe('tool-result');
    });

    it('shows login/verify when unregistered and logout when registered', () => {
        const names = (
            identity: Parameters<typeof buildManifest>[0]['identity']
        ) =>
            buildManifest({
                tools: [],
                identity,
                mcpUrl: 'x',
                cliVersion: 'x',
            }).commands.map((c) => c.name);

        const unreg = names({ status: 'unregistered', client_id: 'c1' });
        expect(unreg).toContain('login');
        expect(unreg).toContain('verify');
        expect(unreg).not.toContain('logout');

        const reg = names({
            status: 'registered',
            client_id: 'c1',
            email: 'a@b.com',
        });
        expect(reg).toContain('logout');
        expect(reg).not.toContain('login');
        expect(reg).not.toContain('verify');
    });

    it('sorts commands alphabetically by name', () => {
        const m = buildManifest({
            tools: [sampleTool],
            identity: { status: 'unregistered' },
            mcpUrl: 'x',
            cliVersion: 'x',
        });
        const names = m.commands.map((c) => c.name);
        const sorted = [...names].sort((a, b) => a.localeCompare(b));
        expect(names).toEqual(sorted);
    });

    it('requires verify code and keeps otp optional', () => {
        const m = buildManifest({
            tools: [],
            identity: { status: 'unregistered' },
            mcpUrl: 'x',
            cliVersion: 'x',
        });
        const verify = m.commands.find((c) => c.name === 'verify');
        expect(verify?.input_schema).toMatchObject({
            required: ['code'],
            properties: {
                code: { type: 'string' },
                otp: { type: 'string' },
            },
        });
    });

    it('describes whoami output with a JSON Schema', () => {
        const m = buildManifest({
            tools: [],
            identity: { status: 'unregistered' },
            mcpUrl: 'x',
            cliVersion: 'x',
        });
        const whoami = m.commands.find((c) => c.name === 'whoami');
        expect(whoami?.output.kind).toBe('json');
        expect(whoami?.output.schema).toMatchObject({
            type: 'object',
            properties: { identity: { enum: ['unregistered', 'registered'] } },
        });
    });
});
