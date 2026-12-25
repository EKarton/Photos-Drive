#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { PhotosDriveClient } from './api/photosDriveClient.js';
import { SystemBrowserOpener } from './auth/browser.js';
import { SystemClock } from './auth/clock.js';
import { SessionManager } from './auth/sessionManager.js';
import { ConfigError, loadConfig } from './config.js';
import { ClipTextEmbedder } from './embeddings/clipTextEmbedder.js';
import { createPhotosDriveMcpServer } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();

  const sessionManager = new SessionManager({
    apiUrl: config.apiUrl,
    openBrowser: config.openBrowser,
    browserOpener: new SystemBrowserOpener(),
    clock: new SystemClock()
  });

  const apiClient = new PhotosDriveClient(config.apiUrl);
  const textEmbedder = new ClipTextEmbedder({
    modelName: config.clipModel,
    dtype: config.clipDtype,
    cacheDir: config.modelCacheDir
  });

  const server = createPhotosDriveMcpServer({
    sessionManager,
    apiClient,
    textEmbedder
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    sessionManager.signOut();
    await server.close();
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((error) => {
  if (error instanceof ConfigError) {
    console.error(`Configuration error: ${error.message}`);
  } else {
    console.error(`Fatal error starting Photos Drive MCP server:`, error);
  }
  process.exit(1);
});
