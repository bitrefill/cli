#!/usr/bin/env node

import { Command } from 'commander';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import {
    ListToolsResultSchema,
    CallToolResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type {
    OAuthClientProvider,
    OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
    OAuthClientMetadata,
    OAuthClientInformationMixed,
    OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
    createHumanFormatter,
    createJsonFormatter,
    type OutputFormatter,
} from './output.js';
import { buildOptionsForTool, parseToolArgs } from './tools.js';
import { generateLlmContextMarkdown } from './llm-context.js';
import { buildManifest } from './manifest.js';
import { runInit } from './init.js';
import { BASE_MCP_URL, IS_DEFAULT_BASE_MCP_URL } from './config.js';

const CLI_VERSION = '0.2.0-beta.0';

/** Subcommands defined by the CLI; MCP tools with the same name are skipped. */
const RESERVED_TOOL_NAMES = new Set([
    'llm-context',
    'init',
    'login',
    'verify',
    'logout',
    'reset',
    'whoami',
    'manifest',
]);

const STATE_VERSION = 1;

const CLI_AUTH_BASE_URL = new URL('/cli/', BASE_MCP_URL);
const CLI_OAUTH_REVOKE_URL = new URL('/oauth/mcp/revoke', BASE_MCP_URL);
const CALLBACK_PORT = 8098;
const CALLBACK_URL = `http://127.0.0.1:${CALLBACK_PORT}/callback`;
const STATE_DIR = path.join(os.homedir(), '.config', 'bitrefill-cli');

function resolveJsonMode(): boolean {
    return process.argv.some((arg) => arg === '--json');
}

function createOutputFormatter(jsonMode: boolean): OutputFormatter {
    return jsonMode ? createJsonFormatter() : createHumanFormatter();
}

// --- Persistent OAuth state ---

interface PendingChallenge {
    type?: string;
    next_step?: string;
    browser_url?: string;
}

interface PersistedState {
    version?: number;
    clientInfo?: OAuthClientInformationMixed;
    tokens?: OAuthTokens;
    email?: string;
    pendingEmail?: string;
    pendingChallenge?: PendingChallenge;
    discoveryState?: OAuthDiscoveryState;
}

function stateFilePath(serverUrl: string): string {
    const host = new URL(serverUrl).host.replace(/[^a-zA-Z0-9.-]/g, '_');
    return path.join(STATE_DIR, `${host}.v${STATE_VERSION}.json`);
}

function loadState(serverUrl: string): PersistedState {
    try {
        const parsed = JSON.parse(
            fs.readFileSync(stateFilePath(serverUrl), 'utf-8')
        ) as PersistedState;
        if (parsed.version !== STATE_VERSION) return {};
        return parsed;
    } catch {
        return {};
    }
}

function saveState(serverUrl: string, state: PersistedState): void {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(
        stateFilePath(serverUrl),
        JSON.stringify({ ...state, version: STATE_VERSION }, null, 2)
    );
}

function clearAccessTokenState(serverUrl: string): void {
    const state = loadState(serverUrl);
    delete state.tokens;
    delete state.email;
    delete state.pendingEmail;
    delete state.pendingChallenge;
    saveState(serverUrl, state);
}

function clearOAuthStore(serverUrl: string): void {
    try {
        fs.unlinkSync(stateFilePath(serverUrl));
    } catch {
        // File missing or unwritable; nothing to do.
    }
}

// --- OAuth ---
function createOAuthProvider(serverUrl: string): OAuthClientProvider {
    let state = loadState(serverUrl);
    const persist = () => saveState(serverUrl, state);

    return {
        get redirectUrl() {
            return undefined;
        },
        prepareTokenRequest(scope): URLSearchParams {
            const cid = state.clientInfo?.client_id;
            if (!cid) {
                throw new Error('No OAuth client ID in saved state');
            }
            const p = new URLSearchParams({
                client_id: cid,
                grant_type: 'client_credentials',
                resource: BASE_MCP_URL,
            });
            if (scope) p.set('scope', scope);
            return p;
        },
        get clientMetadata(): OAuthClientMetadata {
            return {
                client_name: 'Bitrefill CLI',
                // Required for the MCP SDK schemas but not used.
                redirect_uris: [CALLBACK_URL],
                grant_types: ['client_credentials'],
                token_endpoint_auth_method: 'none',
            };
        },
        clientInformation() {
            return state.clientInfo;
        },
        saveClientInformation(info: OAuthClientInformationMixed) {
            state.clientInfo = info;
            persist();
        },
        tokens() {
            return state.tokens;
        },
        saveTokens(t: OAuthTokens) {
            state.tokens = t;
            delete state.email;
            persist();
        },
        redirectToAuthorization() {
            // client_credentials only; no browser redirect.
        },
        saveCodeVerifier() {
            // Authorization code flow is not used.
        },
        codeVerifier() {
            throw new Error(
                'Authorization code flow is not used by the Bitrefill CLI'
            );
        },
        discoveryState() {
            return state.discoveryState;
        },
        saveDiscoveryState(ds: OAuthDiscoveryState) {
            state.discoveryState = ds;
            persist();
        },
        invalidateCredentials(
            scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'
        ) {
            if (scope === 'all') state = {};
            else if (scope === 'tokens') delete state.tokens;
            else if (scope === 'client') delete state.clientInfo;
            else if (scope === 'discovery') delete state.discoveryState;
            persist();
        },
    };
}

function createOAuthSuppressNoise(formatter: OutputFormatter) {
    return (err: Error) => {
        if (err instanceof UnauthorizedError) return;
        if (err.message?.includes('SSE stream disconnected')) return;
        if (err.message?.includes('Failed to open SSE stream')) return;
        formatter.clientError(err);
    };
}

// --- MCP connection ---

async function createMcpClient(
    url: string,
    formatter: OutputFormatter
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
    const suppressNoise = createOAuthSuppressNoise(formatter);
    const authProvider = createOAuthProvider(url);

    const connectOnce = async () => {
        const client = new Client({
            name: 'bitrefill-cli',
            version: CLI_VERSION,
        });
        client.onerror = suppressNoise;
        const transport = new StreamableHTTPClientTransport(new URL(url), {
            authProvider,
        });
        await client.connect(transport);
        return { client, transport };
    };

    try {
        return await connectOnce();
    } catch (err) {
        // First attempt triggers the OAuth dance via authProvider; retry once
        // the tokens are persisted.
        if (!(err instanceof UnauthorizedError)) throw err;
        return await connectOnce();
    }
}

// --- Init (pre-connect) ---

const INIT_HELP = `Usage: bitrefill init [options]

Set up the CLI: register with OpenClaw.

Options:
  --openclaw          Force OpenClaw integration even if not auto-detected
  -h, --help          Display help for command`;

function detectInitInvocation(): { isInit: boolean; hasHelp: boolean } {
    const isInit = process.argv.some((arg, i) => arg === 'init' && i >= 2);
    const hasHelp =
        process.argv.includes('--help') || process.argv.includes('-h');
    return { isInit, hasHelp };
}

async function handleInit(): Promise<void> {
    const formatter = createOutputFormatter(resolveJsonMode());
    try {
        await runInit({
            openclaw: process.argv.includes('--openclaw'),
        });
        clearOAuthStore(BASE_MCP_URL);
    } catch (err) {
        formatter.error(err);
        process.exit(1);
    }
}

function parseJsonResponse(raw: string): unknown {
    if (!raw.trim()) return undefined;
    try {
        return JSON.parse(raw) as unknown;
    } catch {
        return undefined;
    }
}

function pickAuthErrorMessage(payload: unknown, fallback: string): string {
    if (!payload || typeof payload !== 'object') {
        return fallback;
    }
    if (
        'error' in payload &&
        typeof payload.error === 'string' &&
        payload.error.trim()
    ) {
        return payload.error;
    }
    if (
        'message' in payload &&
        typeof payload.message === 'string' &&
        payload.message.trim()
    ) {
        return payload.message;
    }
    return fallback;
}

async function postCliAuth(
    endpoint: 'login' | 'verify',
    body: Record<string, string>,
    accessToken: string
): Promise<unknown> {
    const url = new URL(endpoint, CLI_AUTH_BASE_URL);
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
            ...body,
            accessToken,
        }),
    });
    const raw = await response.text();
    const payload = parseJsonResponse(raw);
    if (!response.ok) {
        throw new Error(
            pickAuthErrorMessage(
                payload,
                `${response.status} ${response.statusText}`.trim()
            )
        );
    }
    return payload;
}

async function revokeAccessToken(
    token: string,
    clientId?: string
): Promise<void> {
    const body = new URLSearchParams({
        token,
        token_type_hint: 'access_token',
    });
    if (clientId?.trim()) {
        body.set('client_id', clientId.trim());
    }

    const response = await fetch(CLI_OAUTH_REVOKE_URL, {
        method: 'POST',
        headers: {
            'content-type': 'application/x-www-form-urlencoded',
        },
        body,
    });

    if (!response.ok) {
        throw new Error(
            `Failed to revoke access token: ${response.status} ${response.statusText}`.trim()
        );
    }
}

function resolveCliAuthAccessToken(): string {
    const oauthAccessToken =
        loadState(BASE_MCP_URL).tokens?.access_token?.trim();
    if (oauthAccessToken) {
        return oauthAccessToken;
    }

    throw new Error(
        'Access token is required for login/verify. Configure credentials first with bitrefill init.'
    );
}

async function revokeIfPresent(formatter: OutputFormatter): Promise<void> {
    const state = loadState(BASE_MCP_URL);
    const accessToken = state.tokens?.access_token?.trim();
    if (!accessToken) return;
    try {
        await revokeAccessToken(accessToken, state.clientInfo?.client_id);
    } catch (err) {
        formatter.clientError(
            err instanceof Error ? err : new Error(String(err))
        );
    }
}

function extractChallenge(payload: unknown): PendingChallenge {
    if (!payload || typeof payload !== 'object') return {};
    const p = payload as Record<string, unknown>;
    return {
        type:
            typeof p.challenge_type === 'string' ? p.challenge_type : undefined,
        next_step: typeof p.next_step === 'string' ? p.next_step : undefined,
        browser_url:
            typeof p.browser_url === 'string' ? p.browser_url : undefined,
    };
}

// FLAG-TO-WILLIAM: server-side, consider re-using the same 2FA challenge
// endpoints bitrefill.com uses for web sign-in, so the CLI inherits the
// user's enrolled factor (TOTP / passkey / email / recovery code / ...)
// instead of maintaining a parallel /cli/login + /cli/verify surface.
// Today /cli/login emails a code regardless of enrollment, which silently
// downgrades hardware 2FA to email — an account-takeover vector via email
// compromise. Once the endpoints relay challenge_type / next_step /
// browser_url, the CLI here just relays them (extractChallenge above);
// no further client work is needed for TOTP, recovery codes, or other
// text-shaped factors. Passkey/WebAuthn lands as a browser_url hand-off
// until native FIDO support is on the table.
async function handleLogin(
    formatter: OutputFormatter,
    email: string
): Promise<void> {
    const accessToken = resolveCliAuthAccessToken();
    const payload = await postCliAuth('login', { email }, accessToken);
    const challenge = extractChallenge(payload);

    saveState(BASE_MCP_URL, {
        ...loadState(BASE_MCP_URL),
        pendingEmail: email,
        pendingChallenge: challenge,
    });

    if (challenge.browser_url) {
        formatter.info(
            `Open ${challenge.browser_url} to authenticate, then re-run any command.`
        );
        return;
    }
    formatter.info(
        challenge.next_step ??
            `Sign-in challenge issued for ${email}. Run: bitrefill verify --code <value> [--otp <value>]`
    );
}

async function handleVerify(
    formatter: OutputFormatter,
    code: string,
    otp?: string,
    commandEmail?: string
): Promise<void> {
    const state = loadState(BASE_MCP_URL);
    const email = commandEmail?.trim() || state.pendingEmail;
    if (!email) {
        throw new Error(
            'No pending login. Run: bitrefill login --email <email> first.'
        );
    }
    if (
        commandEmail &&
        state.pendingEmail &&
        commandEmail !== state.pendingEmail
    ) {
        throw new Error(
            `Email mismatch: pending login is for ${state.pendingEmail}. Re-run bitrefill login --email ${commandEmail} first.`
        );
    }

    const accessToken = resolveCliAuthAccessToken();
    const payload: Record<string, string> = { email, code };
    if (otp?.trim()) {
        payload.otp = otp.trim();
    }
    await postCliAuth('verify', payload, accessToken);
    const {
        pendingEmail: _e,
        pendingChallenge: _c,
        ...rest
    } = loadState(BASE_MCP_URL);
    saveState(BASE_MCP_URL, { ...rest, email });
    formatter.info(`Signed in as ${email}.`);
}

async function handleLogout(formatter: OutputFormatter): Promise<void> {
    await revokeIfPresent(formatter);
    clearAccessTokenState(BASE_MCP_URL);
    formatter.info('Signed out.');
}

function isRegistered(serverUrl: string): string | undefined {
    return loadState(serverUrl).email;
}

function getClientId(serverUrl: string): string | undefined {
    return loadState(serverUrl).clientInfo?.client_id;
}

// --- Main ---

async function main(): Promise<void> {
    const init = detectInitInvocation();
    if (init.isInit && init.hasHelp) {
        console.log(INIT_HELP);
        return;
    }
    if (init.isInit) {
        await handleInit();
        return;
    }

    const formatter = createOutputFormatter(resolveJsonMode());

    if (!IS_DEFAULT_BASE_MCP_URL) {
        process.stderr.write(
            `[bitrefill] using ${new URL(BASE_MCP_URL).host} (BASE_URL override)\n`
        );
    }

    // Phase 1: connect and discover tools
    let connected;
    try {
        connected = await createMcpClient(BASE_MCP_URL, formatter);
    } catch (err) {
        if (err instanceof UnauthorizedError) {
            throw new Error(
                'Failed to establish a session with Bitrefill. Try: bitrefill reset, then re-run.'
            );
        }
        if (
            err instanceof Error &&
            /ENOTFOUND|ECONNREFUSED|fetch failed|getaddrinfo/i.test(err.message)
        ) {
            throw new Error(
                `Cannot reach ${BASE_MCP_URL}. Check your network${IS_DEFAULT_BASE_MCP_URL ? '' : ' and BASE_URL'}.`
            );
        }
        throw err;
    }
    const { client, transport } = connected;

    const registeredEmail = isRegistered(BASE_MCP_URL);
    const clientId = getClientId(BASE_MCP_URL);
    const identity = registeredEmail
        ? ({
              status: 'registered',
              client_id: clientId,
              email: registeredEmail,
          } as const)
        : ({ status: 'unregistered', client_id: clientId } as const);

    const toolsResult = await client.request(
        { method: 'tools/list', params: {} },
        ListToolsResultSchema
    );
    const tools = toolsResult.tools;

    let description = `Bitrefill CLI - browse, buy, and manage gift cards, mobile top-ups, and eSIMs.

Terms: https://www.bitrefill.com/terms
Privacy: https://www.bitrefill.com/privacy`;

    if (registeredEmail) {
        description += `\n\nSigned in as: ${registeredEmail}${clientId ? ` (client_id: ${clientId})` : ''}`;
    } else if (clientId) {
        description += `\n\nIdentity: unregistered (client_id: ${clientId})`;
    }

    description += `\n\nFor a machine-readable schema of every command, run \`bitrefill manifest\`.`;

    // Phase 2: build CLI from discovered tools
    const program = new Command()
        .name('bitrefill')
        .description(description)
        .version(CLI_VERSION)
        .option(
            '--json',
            'Output raw JSON (TOON decoded); use with jq. Non-result messages go to stderr.'
        );

    program
        .command('init')
        .description('Set up the CLI: register with OpenClaw')
        .option(
            '--openclaw',
            'Force OpenClaw integration even if not auto-detected'
        )
        .action(() => {
            formatter.info('init has already been handled.');
        });

    program
        .command('llm-context')
        .description(
            'Emit MCP tools reference as Markdown (for CLAUDE.md, Cursor rules, Copilot instructions)'
        )
        .option(
            '-o, --output <file>',
            'Write Markdown to a file instead of stdout'
        )
        .action((opts: { output?: string }) => {
            const md = generateLlmContextMarkdown(tools, {
                mcpUrl: BASE_MCP_URL,
                programName: program.name(),
                manifest: buildManifest({
                    tools,
                    identity,
                    mcpUrl: BASE_MCP_URL,
                    cliVersion: CLI_VERSION,
                }),
            });
            if (opts.output) {
                fs.writeFileSync(opts.output, md, 'utf-8');
            } else {
                process.stdout.write(md);
            }
        });

    program
        .command('manifest')
        .description(
            'Emit a JSON manifest describing all commands and their schemas.'
        )
        .option('-o, --output <file>', 'Write JSON to a file instead of stdout')
        .action((opts: { output?: string }) => {
            const manifest = buildManifest({
                tools,
                identity,
                mcpUrl: BASE_MCP_URL,
                cliVersion: CLI_VERSION,
            });
            if (opts.output) {
                fs.writeFileSync(
                    opts.output,
                    JSON.stringify(manifest, null, 2),
                    'utf-8'
                );
                formatter.info(`Wrote manifest to ${opts.output}`);
                return;
            }
            formatter.result([
                { type: 'text', text: JSON.stringify(manifest) },
            ]);
        });

    program
        .command('whoami')
        .description('Show the current CLI identity.')
        .action(() => {
            const email = isRegistered(BASE_MCP_URL);
            const cid = getClientId(BASE_MCP_URL);
            if (resolveJsonMode()) {
                const payload = email
                    ? { identity: 'registered', email, client_id: cid }
                    : { identity: 'unregistered', client_id: cid };
                formatter.result([
                    { type: 'text', text: JSON.stringify(payload) },
                ]);
                return;
            }
            if (email) {
                formatter.info(
                    `Signed in as: ${email}${cid ? ` (client_id: ${cid})` : ''}`
                );
            } else if (cid) {
                formatter.info(`Identity: unregistered (client_id: ${cid})`);
            } else {
                formatter.info(
                    'Identity: unregistered (no session). Run any command to establish one.'
                );
            }
        });

    program
        .command('reset')
        .description(
            'Clear all local state (rotates client_id and revokes any active session).'
        )
        .action(async () => {
            await revokeIfPresent(formatter);
            clearOAuthStore(BASE_MCP_URL);
            formatter.info(
                'Local state cleared. The next command starts a fresh session.'
            );
        });

    if (!registeredEmail) {
        program
            .command('login')
            .description('Send a verification code to your email.')
            .requiredOption(
                '--email <email>',
                'Email to send the verification code to'
            )
            .action(async (opts: { email: string }) => {
                await handleLogin(formatter, opts.email);
            });

        program
            .command('verify')
            .description('Verify your email code and optionally provide OTP.')
            .option(
                '--email <email>',
                'Email used during login (optional; uses the pending login if omitted)'
            )
            .requiredOption(
                '--code <value>',
                'Email verification code sent during login.'
            )
            .option(
                '--otp <value>',
                'Optional OTP/TOTP code if your account requires a second factor.'
            )
            .action(
                async (opts: {
                    email?: string;
                    code: string;
                    otp?: string;
                }) => {
                    await handleVerify(
                        formatter,
                        opts.code,
                        opts.otp,
                        opts.email
                    );
                }
            );
    }

    if (registeredEmail) {
        program
            .command('logout')
            .description('Revoke the session and sign out (keeps client_id).')
            .action(async () => {
                await handleLogout(formatter);
            });
    }

    // Register each MCP tool as a subcommand
    for (const tool of tools) {
        if (RESERVED_TOOL_NAMES.has(tool.name)) continue;
        const sub = program
            .command(tool.name)
            .description(tool.description ?? '');

        buildOptionsForTool(sub, tool);

        sub.action(async (opts: Record<string, string | undefined>) => {
            const args = parseToolArgs(opts, tool);
            const result = await client.request(
                {
                    method: 'tools/call',
                    params: { name: tool.name, arguments: args },
                },
                CallToolResultSchema
            );
            formatter.result(result.content ?? []);
        });
    }

    // Phase 3: parse argv and execute
    program.hook('postAction', async () => {
        await transport.close();
    });

    await program.parseAsync(process.argv);
}

main().catch((err) => {
    const formatter = createOutputFormatter(resolveJsonMode());
    formatter.error(err);
    process.exit(1);
});
