import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

/** Must match the model used to embed photos in Photos Drive (768-dim CLIP). */
export const DEFAULT_CLIP_MODEL = 'Xenova/clip-vit-large-patch14';

export type ClipDType = 'fp32' | 'fp16' | 'q8' | 'int8' | 'uint8' | 'q4';

/** Runtime configuration for the MCP server, read from environment variables. */
export interface Config {
  /** The base URL of the Photos Drive Web API (no trailing slash). */
  readonly apiUrl: string;

  /** Where the CLIP text model is cached (shared across all AI agents). */
  readonly modelCacheDir: string;

  /** The CLIP model used to embed text queries. */
  readonly clipModel: string;

  /** The ONNX data type of the CLIP model. */
  readonly clipDtype: ClipDType;

  /** Whether to automatically open the browser when sign-in is required. */
  readonly openBrowser: boolean;
}

/** Thrown when the MCP server is misconfigured. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Validates PHOTOS_DRIVE_API_URL: requires https:// for remote hosts so Bearer
 * JWTs are never sent over plaintext HTTP (allowing http:// only on localhost),
 * and strips trailing slashes/query/hash for clean route concatenation.
 */
const apiUrlSchema = z
  .url(
    'PHOTOS_DRIVE_API_URL must be a valid URL (e.g. https://photos-drive-api.example.com).'
  )
  .transform((rawUrl) => new URL(rawUrl))
  .refine(
    (url) =>
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && LOCALHOST_HOSTNAMES.has(url.hostname)),
    'PHOTOS_DRIVE_API_URL must use https:// (http:// is only allowed for localhost).'
  )
  .transform((url) => `${url.origin}${url.pathname}`.replace(/\/+$/, ''));

function buildEnvSchema(homeDir: string) {
  return z.object({
    PHOTOS_DRIVE_API_URL: apiUrlSchema,
    XDG_CACHE_HOME: z.string().default(path.join(homeDir, '.cache')),
    PHOTOS_DRIVE_MODEL_CACHE_DIR: z.string().optional(),
    PHOTOS_DRIVE_CLIP_MODEL: z.string().default(DEFAULT_CLIP_MODEL),
    PHOTOS_DRIVE_CLIP_DTYPE: z
      .enum(['fp32', 'fp16', 'q8', 'int8', 'uint8', 'q4'])
      .default('fp32'),
    PHOTOS_DRIVE_OPEN_BROWSER: z
      .string()
      .default('true')
      .transform((value) => value.toLowerCase())
      .pipe(z.enum(['true', '1', 'yes', 'false', '0', 'no']))
      .transform(
        (value) => value === 'true' || value === '1' || value === 'yes'
      )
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
  // Treat empty-string env vars as unset so Zod defaults and optionals apply.
  const nonEmptyEnv = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== '')
  );

  const parsed = buildEnvSchema(homeDir).safeParse(nonEmptyEnv);
  if (!parsed.success) {
    throw new ConfigError(z.prettifyError(parsed.error));
  }

  return {
    apiUrl: parsed.data.PHOTOS_DRIVE_API_URL,
    modelCacheDir:
      parsed.data.PHOTOS_DRIVE_MODEL_CACHE_DIR ??
      path.join(parsed.data.XDG_CACHE_HOME, 'photos-drive', 'models'),
    clipModel: parsed.data.PHOTOS_DRIVE_CLIP_MODEL,
    clipDtype: parsed.data.PHOTOS_DRIVE_CLIP_DTYPE,
    openBrowser: parsed.data.PHOTOS_DRIVE_OPEN_BROWSER
  };
}
