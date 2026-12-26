import { metadataHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/metadata.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import cors from 'cors';
import type { Express, Request, Response } from 'express';
import type { PhotosDriveClient } from './api/photosDriveClient.js';
import type { Clock } from './auth/clock.js';
import { JwtAccessTokenVerifier } from './auth/jwtAccessTokenVerifier.js';
import { HostedMcpAuthAdapter } from './auth/mcpAuthAdapter.js';
import type { HttpConfig } from './config.js';
import type { TextEmbedder } from './embeddings/textEmbedder.js';
import { createPhotosDriveMcpServer } from './server.js';

export interface HostedMcpAppDependencies {
  readonly config: HttpConfig;
  readonly apiClient: PhotosDriveClient;
  readonly textEmbedder: TextEmbedder;
  readonly clock: Clock;
  readonly tokenVerifier?: OAuthTokenVerifier;
}

/**
 * Creates the Express application for hosted Streamable HTTP MCP mode as a
 * pure, stateless RFC 9728 OAuth Resource Server:
 * - GET /.well-known/oauth-protected-resource/mcp pointing to Photos Drive Web API
 * - POST /mcp protected by EdDSA Bearer JWT verification (zero secrets, zero state)
 * - GET /health for container/platform readiness probes
 */
export function createHostedMcpApp(deps: HostedMcpAppDependencies): Express {
  const { config, apiClient, textEmbedder, clock } = deps;
  const tokenVerifier =
    deps.tokenVerifier ??
    new JwtAccessTokenVerifier(config.jwtPublicKey, clock);

  const app = createMcpExpressApp({
    host: config.httpHost,
    allowedHosts: [...config.allowedHosts]
  });

  app.set('trust proxy', config.trustProxyHops);

  const publicBaseUrl = new URL(config.publicUrl);
  const resourceServerUrl = new URL('/mcp', publicBaseUrl);
  const resourceMetadataUrl =
    getOAuthProtectedResourceMetadataUrl(resourceServerUrl);
  const authorizationServerOrigin = new URL(config.apiUrl).origin;

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use(
    '/.well-known/oauth-protected-resource/mcp',
    metadataHandler({
      resource: resourceServerUrl.href,
      authorization_servers: [authorizationServerOrigin],
      resource_name: 'Photos Drive MCP',
      bearer_methods_supported: ['header']
    })
  );

  const allowedCorsOrigins = new Set([
    publicBaseUrl.origin,
    ...config.allowedOrigins
  ]);
  const mcpCors = cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      callback(null, allowedCorsOrigins.has(origin));
    },
    exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate']
  });

  const bearerAuth = requireBearerAuth({
    verifier: tokenVerifier,
    resourceMetadataUrl
  });

  app.options('/mcp', mcpCors);

  app.post('/mcp', mcpCors, bearerAuth, async (req: Request, res: Response) => {
    const server = createPhotosDriveMcpServer({
      authAdapter: new HostedMcpAuthAdapter(config.apiUrl, clock),
      apiClient,
      textEmbedder
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('Error handling MCP HTTP request:', error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null
        });
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null
    });
  };

  app.get('/mcp', mcpCors, methodNotAllowed);
  app.delete('/mcp', mcpCors, methodNotAllowed);

  return app;
}
