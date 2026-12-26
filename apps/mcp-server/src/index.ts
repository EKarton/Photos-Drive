#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { PhotosDriveClient } from './api/photosDriveClient.js';
import { SystemBrowserOpener } from './auth/browser.js';
import { SystemClock } from './auth/clock.js';
import { SessionManager } from './auth/sessionManager.js';
import { ConfigError, loadConfig } from './config.js';
import { ClipTextEmbedder } from './embeddings/clipTextEmbedder.js';
import { createHostedMcpApp } from './httpApp.js';
import { createPhotosDriveMcpServer } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const clock = new SystemClock();
  const apiClient = new PhotosDriveClient(config.apiUrl);
  const textEmbedder = new ClipTextEmbedder({
    modelName: config.clipModel,
    dtype: config.clipDtype,
    cacheDir: config.modelCacheDir
  });

  if (config.transport === 'http') {
    const app = createHostedMcpApp({
      config,
      apiClient,
      textEmbedder,
      clock
    });

    const httpServer = app.listen(config.port, config.httpHost, () => {
      console.error(
        `Photos Drive MCP HTTP server listening on http://${config.httpHost}:${config.port}/mcp (public URL: ${config.publicUrl})`
      );
    });

    const shutdown = () => {
      httpServer.close(() => {
        process.exit(0);
      });
    };

    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  const sessionManager = new SessionManager({
    apiUrl: config.apiUrl,
    openBrowser: config.openBrowser,
    browserOpener: new SystemBrowserOpener(),
    clock
  });

  const server = createPhotosDriveMcpServer({
    auth: { mode: 'local', sessionManager },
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
