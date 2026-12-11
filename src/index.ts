#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { RefactorService } from './refactor.js';
import { registerTools } from './tools.js';

const SERVER_NAME = 'refactor-mcp';
const SERVER_VERSION = '0.1.0';

async function main(): Promise<void> {
  const config = loadConfig();
  const service = new RefactorService(config);
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  registerTools(server, service);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write(`${SERVER_NAME}: received ${signal}, shutting down\n`);
    try {
      await service.close();
      await server.close();
    } catch (error) {
      process.stderr.write(`${SERVER_NAME}: shutdown error: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`${SERVER_NAME}: started (autoInstall=${config.autoInstall}, timeoutMs=${config.requestTimeoutMs})\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${SERVER_NAME}: startup failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
