import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

/** Must match the model used to embed photos in Photos Drive (768-dim CLIP). */
export const DEFAULT_CLIP_MODEL = 'Xenova/clip-vit-large-patch14';

export type ClipDType = 'fp32' | 'fp16' | 'q8' | 'int8' | 'uint8' | 'q4';

export type McpTransportMode = 'stdio' | 'http';

export interface BaseConfig {
  /** The base URL of the Photos Drive Web API (no trailing slash). */
  readonly apiUrl: string;

  /** Where the CLIP text model is cached (shared across all AI agents). */
  readonly modelCacheDir: string;

  /** The CLIP model used to embed text queries. */
  readonly clipModel: string;

  /** The ONNX data type of the CLIP model. */
  readonly clipDtype: ClipDType;
}

export interface StdioConfig extends BaseConfig {
  readonly transport: 'stdio';

  /** Whether to automatically open the browser when sign-in is required. */
  readonly openBrowser: boolean;
}

export interface HttpConfig extends BaseConfig {
  readonly transport: 'http';

  /** TCP port to listen on in hosted HTTP mode. */
  readonly port: number;

  /** Interface/host to bind to (e.g. 127.0.0.1 locally, 0.0.0.0 in Docker). */
  readonly httpHost: string;

  /** Public origin/base URL of this hosted MCP server (no trailing slash). */
  readonly publicUrl: string;

  /** Ed25519 SPKI PEM public key used to verify Photos Drive MCP access JWTs. */
  readonly jwtPublicKey: string;

  /**
   * Symmetric secret (>= 32 chars) used to sign/encrypt stateless OAuth
   * handshake tokens (client IDs, upstream state JWE, and 60s auth code JWEs).
   * Share the same value across replicas for multi-instance deployments.
   */
  readonly oauthSecret: string;

  /** Number of reverse proxy hops to trust for X-Forwarded-For rate limiting. */
  readonly trustProxyHops: number;

  /** Allowed Host header hostnames for DNS rebinding protection. */
  readonly allowedHosts: readonly string[];

  /**
   * Optional allowlist of HTTPS origins permitted for non-loopback OAuth
   * client redirect URIs during Dynamic Client Registration.
   */
  readonly allowedRedirectOrigins: readonly string[];
}

/** Runtime configuration for the MCP server, read from environment variables. */
export type Config = StdioConfig | HttpConfig;

/** Thrown when the MCP server is misconfigured. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function parseCommaSeparatedList(raw: string): string[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function buildSecureUrlSchema(
  envVarName: string,
  disallowQueryAndHash = false
) {
  return z
    .url(
      `${envVarName} must be a valid URL (e.g. https://photos-drive.example.com).`
    )
    .transform((rawUrl) => new URL(rawUrl))
    .refine(
      (url) =>
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && LOCALHOST_HOSTNAMES.has(url.hostname)),
      `${envVarName} must use https:// (http:// is only allowed for localhost).`
    )
    .refine(
      (url) => !disallowQueryAndHash || (!url.search && !url.hash),
      `${envVarName} must not contain a query string or hash fragment.`
    )
    .transform((url) => `${url.origin}${url.pathname}`.replace(/\/+$/, ''));
}

function buildEnvSchema(homeDir: string) {
  return z
    .object({
      // Require https:// for remote hosts so Bearer JWTs are never sent over
      // plaintext HTTP (allowing http:// only on localhost), and strip trailing
      // slashes/query/hash for clean route concatenation.
      PHOTOS_DRIVE_API_URL: buildSecureUrlSchema('PHOTOS_DRIVE_API_URL'),
      XDG_CACHE_HOME: z.string().min(1).default(path.join(homeDir, '.cache')),
      PHOTOS_DRIVE_MODEL_CACHE_DIR: z.string().min(1).optional(),
      PHOTOS_DRIVE_CLIP_MODEL: z.string().min(1).default(DEFAULT_CLIP_MODEL),
      PHOTOS_DRIVE_CLIP_DTYPE: z
        .enum(['fp32', 'fp16', 'q8', 'int8', 'uint8', 'q4'])
        .default('fp32'),
      PHOTOS_DRIVE_MCP_TRANSPORT: z.enum(['stdio', 'http']).default('stdio'),
      PHOTOS_DRIVE_OPEN_BROWSER: z
        .string()
        .default('true')
        .transform((value) => value.toLowerCase())
        .pipe(z.enum(['true', '1', 'yes', 'false', '0', 'no']))
        .transform(
          (value) => value === 'true' || value === '1' || value === 'yes'
        ),
      PORT: z.coerce.number().int().min(1).max(65535).default(3001),
      PHOTOS_DRIVE_MCP_HOST: z.string().min(1).default('127.0.0.1'),
      PHOTOS_DRIVE_MCP_PUBLIC_URL: buildSecureUrlSchema(
        'PHOTOS_DRIVE_MCP_PUBLIC_URL',
        true
      ).optional(),
      PHOTOS_DRIVE_JWT_PUBLIC_KEY: z
        .string()
        .min(1)
        .transform((value) => value.replace(/\\n/g, '\n'))
        .optional(),
      PHOTOS_DRIVE_MCP_OAUTH_SECRET: z
        .string()
        .min(
          32,
          'PHOTOS_DRIVE_MCP_OAUTH_SECRET must be at least 32 characters (e.g. openssl rand -base64 32).'
        )
        .optional(),
      PHOTOS_DRIVE_TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
      PHOTOS_DRIVE_MCP_ALLOWED_HOSTS: z
        .string()
        .min(1)
        .transform(parseCommaSeparatedList)
        .optional(),
      PHOTOS_DRIVE_MCP_ALLOWED_REDIRECT_ORIGINS: z
        .string()
        .min(1)
        .transform(parseCommaSeparatedList)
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
          'PHOTOS_DRIVE_MCP_ALLOWED_REDIRECT_ORIGINS must be comma-separated https:// origins (e.g. https://claude.ai).'
        )
        .optional()
    })
    .superRefine((data, ctx) => {
      if (data.PHOTOS_DRIVE_MCP_TRANSPORT !== 'http') {
        return;
      }

      if (!data.PHOTOS_DRIVE_MCP_PUBLIC_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['PHOTOS_DRIVE_MCP_PUBLIC_URL'],
          message:
            'PHOTOS_DRIVE_MCP_PUBLIC_URL is required when PHOTOS_DRIVE_MCP_TRANSPORT=http.'
        });
      }

      if (!data.PHOTOS_DRIVE_JWT_PUBLIC_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['PHOTOS_DRIVE_JWT_PUBLIC_KEY'],
          message:
            'PHOTOS_DRIVE_JWT_PUBLIC_KEY is required when PHOTOS_DRIVE_MCP_TRANSPORT=http.'
        });
      }

      if (!data.PHOTOS_DRIVE_MCP_OAUTH_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['PHOTOS_DRIVE_MCP_OAUTH_SECRET'],
          message:
            'PHOTOS_DRIVE_MCP_OAUTH_SECRET is required when PHOTOS_DRIVE_MCP_TRANSPORT=http.'
        });
      }
    });
}

/**
 * Reads and validates the MCP server config from environment variables.
 *
 * @throws ConfigError if any variable is missing or invalid.
 */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): Config {
  const parsed = buildEnvSchema(homeDir).safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(z.prettifyError(parsed.error));
  }

  const base: BaseConfig = {
    apiUrl: parsed.data.PHOTOS_DRIVE_API_URL,
    modelCacheDir:
      parsed.data.PHOTOS_DRIVE_MODEL_CACHE_DIR ??
      path.join(parsed.data.XDG_CACHE_HOME, 'photos-drive', 'models'),
    clipModel: parsed.data.PHOTOS_DRIVE_CLIP_MODEL,
    clipDtype: parsed.data.PHOTOS_DRIVE_CLIP_DTYPE
  };

  if (parsed.data.PHOTOS_DRIVE_MCP_TRANSPORT === 'http') {
    const publicUrl = parsed.data.PHOTOS_DRIVE_MCP_PUBLIC_URL!;
    const defaultAllowedHosts = [new URL(publicUrl).hostname];
    return {
      ...base,
      transport: 'http',
      port: parsed.data.PORT,
      httpHost: parsed.data.PHOTOS_DRIVE_MCP_HOST,
      publicUrl,
      jwtPublicKey: parsed.data.PHOTOS_DRIVE_JWT_PUBLIC_KEY!,
      oauthSecret: parsed.data.PHOTOS_DRIVE_MCP_OAUTH_SECRET!,
      trustProxyHops: parsed.data.PHOTOS_DRIVE_TRUST_PROXY_HOPS,
      allowedHosts:
        parsed.data.PHOTOS_DRIVE_MCP_ALLOWED_HOSTS ?? defaultAllowedHosts,
      allowedRedirectOrigins:
        parsed.data.PHOTOS_DRIVE_MCP_ALLOWED_REDIRECT_ORIGINS ?? []
    };
  }

  return {
    ...base,
    transport: 'stdio',
    openBrowser: parsed.data.PHOTOS_DRIVE_OPEN_BROWSER
  };
}
