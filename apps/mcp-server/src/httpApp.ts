import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import {
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter
} from '@modelcontextprotocol/sdk/server/auth/router.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import cors from 'cors';
import type { Express, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { PhotosDriveClient } from './api/photosDriveClient.js';
import type { Clock } from './auth/clock.js';
import { HostedOAuthProvider } from './auth/hostedOAuthProvider.js';
import { HostedMcpAuthAdapter } from './auth/mcpAuthAdapter.js';
import type { HttpConfig } from './config.js';
import type { TextEmbedder } from './embeddings/textEmbedder.js';
import { createPhotosDriveMcpServer } from './server.js';

export interface HostedMcpAppDependencies {
  readonly config: HttpConfig;
  readonly apiClient: PhotosDriveClient;
  readonly textEmbedder: TextEmbedder;
  readonly clock: Clock;
  readonly oauthProvider?: HostedOAuthProvider;
}

/**
 * Creates the Express application for hosted Streamable HTTP MCP mode:
 * - OAuth 2.1 metadata, Dynamic Client Registration, /authorize, /token
 * - /oauth/callback bridging Google Sign-In from Photos Drive Web API
 * - Stateless per-request Streamable HTTP /mcp protected by Bearer EdDSA JWTs
 * - /health for container/platform readiness probes
 */
export function createHostedMcpApp(deps: HostedMcpAppDependencies): Express {
  const { config, apiClient, textEmbedder, clock } = deps;
  const oauthProvider =
    deps.oauthProvider ??
    new HostedOAuthProvider({
      apiUrl: config.apiUrl,
      publicUrl: config.publicUrl,
      jwtPublicKey: config.jwtPublicKey,
      oauthSecret: config.oauthSecret,
      clock,
      allowedRedirectOrigins: config.allowedRedirectOrigins
    });

  const app = createMcpExpressApp({
    host: config.httpHost,
    allowedHosts: [...config.allowedHosts]
  });

  app.set('trust proxy', config.trustProxyHops);

  const publicBaseUrl = new URL(config.publicUrl);
  const resourceServerUrl = new URL('/mcp', publicBaseUrl);
  const resourceMetadataUrl =
    getOAuthProtectedResourceMetadataUrl(resourceServerUrl);

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok' });
  });

  app.use(
    mcpAuthRouter({
      provider: oauthProvider,
      issuerUrl: publicBaseUrl,
      baseUrl: publicBaseUrl,
      resourceServerUrl,
      resourceName: 'Photos Drive MCP',
      clientRegistrationOptions: {
        clientIdGeneration: false
      }
    })
  );

  app.get(
    '/oauth/callback',
    rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 50,
      standardHeaders: true,
      legacyHeaders: false
    }),
    async (req: Request, res: Response) => {
      await oauthProvider.handleUpstreamCallback(req, res);
    }
  );

  const allowedCorsOrigins = new Set([
    publicBaseUrl.origin,
    ...config.allowedRedirectOrigins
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
    verifier: oauthProvider,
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
