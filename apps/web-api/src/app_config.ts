import { z } from 'zod';

/**
 * A set of config variables
 */
export type AppConfig = {
  /** The client id of the Google OAuth2 login flow. */
  googleLoginClientId: string;

  /** The client secret of the Google OAuth2 login flow. */
  googleLoginClientSecret: string;

  /** The callback uri of the Google OAuth2 login flow (should match whats in GCP).  */
  googleLoginCallbackUri: string;

  /** The JWT public key used to generate the access token. */
  accessTokenJwtPublicKey: string;

  /** The JWT private key used to generate the access token. */
  accessTokenJwtPrivateKey: string;

  /** The allowed subject for the access token. */
  accessTokenAllowedSubject: string;

  /** The server port. */
  serverPort: number;

  /** The number of trust proxies. */
  trustProxyHops: number;

  /** The file path to the vault. */
  vaultFilePath: string;

  /** The MongoDB connection string to the vault */
  vaultMongoDb: string;

  /** The frontend endpoint for CORS. */
  corsFrontendEndpoint: string;

  /** The Mapbox API token. */
  mapboxApiToken: string;

  /** The OpenTelemetry service name. */
  otelServiceName: string;

  /** The OpenTelemetry OTLP exporter endpoint URL. */
  otelExporterEndpoint: string;

  /**
   * The Google OAuth2 callback URI used by the unified OAuth 2.1 Authorization
   * Server (should point to /auth/v1/oauth/google/callback or
   * /auth/v1/cli/google/callback on this server and be registered in GCP).
   * Falls back to CLI_LOGIN_GOOGLE_CALLBACK_URI when OAUTH_GOOGLE_CALLBACK_URI
   * is unset. Unified OAuth / CLI / MCP login is disabled when empty.
   */
  oauthGoogleCallbackUri: string;

  /** Alias for oauthGoogleCallbackUri kept for backwards compatibility. */
  cliLoginGoogleCallbackUri: string;

  /** How long Web UI access tokens live for, in seconds. */
  webUiAccessTokenTtlSeconds: number;

  /** How long CLI / MCP access tokens live for, in seconds. */
  cliAccessTokenTtlSeconds: number;

  /**
   * Optional comma-separated allowlist of https:// origins permitted for
   * non-loopback OAuth client redirect URIs during MCP Dynamic Client
   * Registration (POST /auth/v1/mcp/register). When empty, any https:// or
   * loopback http:// redirect URI is allowed.
   */
  cliOAuthAllowedRedirectOrigins: readonly string[];
};

const cliOAuthAllowedRedirectOriginsSchema = z
  .string()
  .default('')
  .transform((raw) =>
    raw
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
  )
  .refine(
    (origins) =>
      origins.every((origin) => {
        try {
          const parsed = new URL(origin);
          return (
            parsed.protocol === 'https:' &&
            parsed.origin === origin &&
            !parsed.search &&
            !parsed.hash
          );
        } catch {
          return false;
        }
      }),
    'CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS entries must be valid https:// origins (e.g. https://claude.ai)'
  );

const appConfigSchema = z
  .object({
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    GOOGLE_CALLBACK_URI: z.string().min(1),
    ACCESS_TOKEN_JWT_PUBLIC_KEY: z.string().min(1),
    ACCESS_TOKEN_JWT_PRIVATE_KEY: z.string().min(1),
    ACCESS_TOKEN_ALLOWED_SUBJECT: z.string().min(1),
    PORT: z.coerce.number().default(3000),
    TRUST_PROXY_HOPS: z.coerce.number().default(1),
    VAULT_FILE_PATH: z.string().default(''),
    VAULT_MONGODB: z.string().default(''),
    CORS_FRONTEND_ENDPOINT: z.string().min(1),
    MAPBOX_API_TOKEN: z.string().default(''),
    OTEL_SERVICE_NAME: z.string().default('photos-drive-web-api'),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().default(''),
    JWT_EXPIRY_IN_MILLISECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(3600000),
    OAUTH_GOOGLE_CALLBACK_URI: z.string().default(''),
    CLI_LOGIN_GOOGLE_CALLBACK_URI: z.string().default(''),
    CLI_ACCESS_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(3600),
    CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS: cliOAuthAllowedRedirectOriginsSchema
  })
  .refine((data) => data.VAULT_FILE_PATH || data.VAULT_MONGODB, {
    message: 'Either VAULT_FILE_PATH or VAULT_MONGODB must be set',
    path: ['VAULT_FILE_PATH', 'VAULT_MONGODB']
  });

/**
 * Returns a set of config variables from environment variables.
 * @returns a set of config variables
 */
export function getAppConfig(): AppConfig {
  const env = appConfigSchema.parse(process.env);

  return {
    googleLoginClientId: env.GOOGLE_CLIENT_ID,
    googleLoginClientSecret: env.GOOGLE_CLIENT_SECRET,
    googleLoginCallbackUri: env.GOOGLE_CALLBACK_URI,
    accessTokenJwtPublicKey: env.ACCESS_TOKEN_JWT_PUBLIC_KEY,
    accessTokenJwtPrivateKey: env.ACCESS_TOKEN_JWT_PRIVATE_KEY,
    accessTokenAllowedSubject: env.ACCESS_TOKEN_ALLOWED_SUBJECT,
    serverPort: env.PORT,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    vaultFilePath: env.VAULT_FILE_PATH,
    vaultMongoDb: env.VAULT_MONGODB,
    corsFrontendEndpoint: env.CORS_FRONTEND_ENDPOINT,
    mapboxApiToken: env.MAPBOX_API_TOKEN,
    otelServiceName: env.OTEL_SERVICE_NAME,
    otelExporterEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    oauthGoogleCallbackUri:
      env.OAUTH_GOOGLE_CALLBACK_URI || env.CLI_LOGIN_GOOGLE_CALLBACK_URI,
    cliLoginGoogleCallbackUri:
      env.OAUTH_GOOGLE_CALLBACK_URI || env.CLI_LOGIN_GOOGLE_CALLBACK_URI,
    webUiAccessTokenTtlSeconds: Math.max(
      1,
      Math.floor(env.JWT_EXPIRY_IN_MILLISECONDS / 1000)
    ),
    cliAccessTokenTtlSeconds: env.CLI_ACCESS_TOKEN_TTL_SECONDS,
    cliOAuthAllowedRedirectOrigins: env.CLI_OAUTH_ALLOWED_REDIRECT_ORIGINS
  };
}
