export const DEFAULT_BASE_MCP_URL = 'https://api.bitrefill.com/mcp';

export const BASE_MCP_URL = process.env.BASE_URL || DEFAULT_BASE_MCP_URL;

export const IS_DEFAULT_BASE_MCP_URL = BASE_MCP_URL === DEFAULT_BASE_MCP_URL;
