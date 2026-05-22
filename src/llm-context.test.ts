import { describe, it, expect } from 'vitest';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { generateLlmContextMarkdown } from './llm-context.js';

describe('generateLlmContextMarkdown', () => {
    it('includes tool name, description, schema, CLI and MCP examples', () => {
        const tools: Tool[] = [
            {
                name: 'search_products',
                description: 'Search catalog.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        query: {
                            type: 'string',
                            description: 'Search query',
                        },
                        limit: {
                            type: 'integer',
                            description: 'Max results',
                        },
                    },
                    required: ['query'],
                },
            },
        ];

        const md = generateLlmContextMarkdown(tools, {
            mcpUrl: 'https://api.bitrefill.com/mcp/test',
            programName: 'bitrefill',
        });

        expect(md).toContain('# Bitrefill MCP — LLM context');
        expect(md).toContain('## Connection');
        expect(md).toContain('https://api.bitrefill.com/mcp/<API_KEY>');
        expect(md).toContain('### `search_products`');
        expect(md).toContain('Search catalog.');
        expect(md).toContain('| `query` |');
        expect(md).toContain('#### Input schema (JSON Schema)');
        expect(md).toContain('"type": "object"');
        expect(md).toContain('#### Example: CLI');
        expect(md).toContain('bitrefill search_products');
        expect(md).toContain('--query');
        expect(md).toContain('#### Example: MCP `tools/call`');
        expect(md).toContain('"method": "tools/call"');
        expect(md).toContain('"name": "search_products"');
    });

    it('sorts tools by name', () => {
        const tools: Tool[] = [
            {
                name: 'zebra',
                inputSchema: { type: 'object', properties: {} },
            },
            {
                name: 'alpha',
                inputSchema: { type: 'object', properties: {} },
            },
        ];

        const md = generateLlmContextMarkdown(tools);
        expect(md.indexOf('`alpha`')).toBeLessThan(md.indexOf('`zebra`'));
    });

    it('embeds the manifest as a fenced JSON block between markers when provided', () => {
        const manifest = { manifest_version: 1, commands: [] };
        const md = generateLlmContextMarkdown([], { manifest });

        expect(md).toContain('## Manifest');
        expect(md).toContain('<!-- manifest:begin -->');
        expect(md).toContain('<!-- manifest:end -->');
        expect(md).toContain('"manifest_version": 1');

        const begin = md.indexOf('<!-- manifest:begin -->');
        const end = md.indexOf('<!-- manifest:end -->');
        const block = md.slice(begin, end);
        expect(block).toContain('```json');
    });

    it('omits the manifest section when no manifest is supplied', () => {
        const md = generateLlmContextMarkdown([]);
        expect(md).not.toContain('## Manifest');
        expect(md).not.toContain('<!-- manifest:begin -->');
    });

    it('includes output schema when present', () => {
        const tools: Tool[] = [
            {
                name: 't',
                inputSchema: { type: 'object', properties: {} },
                outputSchema: {
                    type: 'object',
                    properties: { ok: { type: 'boolean' } },
                },
            },
        ];

        const md = generateLlmContextMarkdown(tools);
        expect(md).toContain('#### Output schema (JSON Schema)');
        expect(md).toContain('"ok"');
    });
});
