import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { generateLlmContextMarkdown } from './llm-context.js';
import { BASE_MCP_URL } from './config.js';

const OPENCLAW_DIR = path.join(os.homedir(), '.openclaw');
const OPENCLAW_CONFIG = path.join(OPENCLAW_DIR, 'openclaw.json');
const OPENCLAW_SKILL_DIR = path.join(OPENCLAW_DIR, 'skills', 'bitrefill');
const OPENCLAW_SKILL_FILE = path.join(OPENCLAW_SKILL_DIR, 'SKILL.md');

export interface InitOptions {
    openclaw?: boolean;
}

export interface InitResult {
    toolCount: number;
    openclawConfigured: boolean;
    skillPath?: string;
}

// --- OpenClaw detection ---

export function detectOpenClaw(forceFlag: boolean): boolean {
    if (forceFlag) return true;
    try {
        fs.accessSync(OPENCLAW_CONFIG, fs.constants.R_OK);
        return true;
    } catch {
        return false;
    }
}

// --- OpenClaw config merge ---

interface OpenClawConfig {
    mcp?: {
        servers?: Record<string, unknown>;
        [key: string]: unknown;
    };
    [key: string]: unknown;
}

function mergeOpenClawConfig(): void {
    let config: OpenClawConfig = {};

    try {
        config = JSON.parse(
            fs.readFileSync(OPENCLAW_CONFIG, 'utf-8')
        ) as OpenClawConfig;
    } catch {
        /* start fresh if missing or malformed */
    }

    if (!config.mcp) config.mcp = {};
    if (!config.mcp.servers) config.mcp.servers = {};

    config.mcp.servers['bitrefill'] = {
        url: BASE_MCP_URL,
        headers: {
            Authorization: 'Bearer ${BITREFILL_API_KEY}',
        },
        name: 'Bitrefill',
        description: 'Gift cards, mobile top-ups, and eSIMs',
    };

    fs.mkdirSync(OPENCLAW_DIR, { recursive: true });
    fs.writeFileSync(
        OPENCLAW_CONFIG,
        JSON.stringify(config, null, 2) + '\n',
        'utf-8'
    );
}

// --- SKILL.md ---

function writeSkillFile(tools: Tool[], mcpUrl: string): string {
    fs.mkdirSync(OPENCLAW_SKILL_DIR, { recursive: true });

    const md = generateLlmContextMarkdown(tools, {
        mcpUrl,
        programName: 'bitrefill',
    });
    fs.writeFileSync(OPENCLAW_SKILL_FILE, md, 'utf-8');
    return OPENCLAW_SKILL_FILE;
}

// --- Orchestrator ---

export async function runInit(opts: InitOptions): Promise<InitResult> {
    const tools: Tool[] = [];

    const openclawDetected = detectOpenClaw(opts.openclaw ?? false);
    let skillPath: string | undefined;

    if (openclawDetected) {
        mergeOpenClawConfig();
        skillPath = writeSkillFile(tools, BASE_MCP_URL);
    }

    const summary = [
        '',
        'Bitrefill initialized.',
        '',
        `  Tools:      ${tools.length} available`,
    ];

    if (openclawDetected) {
        summary.push(
            '  OpenClaw:   registered (env-var ref, no plaintext key in config)'
        );
        summary.push(`  SKILL.md:   ${skillPath}`);
    }

    summary.push('');
    summary.push('Try it:');

    if (openclawDetected) {
        summary.push(
            '  Telegram:  "Search for Netflix gift cards on Bitrefill"'
        );
    }

    summary.push('  CLI:       bitrefill search-products --query "Netflix"');
    summary.push('');

    process.stderr.write(summary.join('\n'));

    return {
        toolCount: tools.length,
        openclawConfigured: openclawDetected,
        skillPath,
    };
}
