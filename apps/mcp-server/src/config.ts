import os from 'node:os';
import path from 'node:path';

/** Runtime configuration for the MCP server, read from environment variables. */
export interface Config {
  /** The base URL of the Photos Drive Web API (no trailing slash). */
  readonly apiUrl: string;

  /** Where the CLIP text model is cached (shared across all AI agents). */
  readonly modelCacheDir: string;

  /** The CLIP model used to embed text queries. */
  readonly clipModel: string;

  /** The ONNX data type of the CLIP model. */
  readonly clipDtype: 'fp32' | 'fp16' | 'q8' | 'int8' | 'uint8' | 'q4';

  /** Whether to automatically open the browser when sign-in is required. */
  readonly openBrowser: boolean;
}

/** Must match the model used to embed photos in Photos Drive (768-dim CLIP). */
export const DEFAULT_CLIP_MODEL = 'Xenova/clip-vit-large-patch14';

const CLIP_DTYPES = ['fp32', 'fp16', 'q8', 'int8', 'uint8', 'q4'] as const;

/** Thrown when the MCP server is misconfigured. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Reads the config from environment variables.
 *
 * @throws ConfigError if a variable is missing or invalid.
 */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): Config {
  const apiUrl = parseApiUrl(env['PHOTOS_DRIVE_API_URL']);
  const cacheHome = env['XDG_CACHE_HOME'] || path.join(homeDir, '.cache');

  const clipDtype = env['PHOTOS_DRIVE_CLIP_DTYPE'] || 'fp32';
  if (!(CLIP_DTYPES as readonly string[]).includes(clipDtype)) {
    throw new ConfigError(
      `PHOTOS_DRIVE_CLIP_DTYPE must be one of ${CLIP_DTYPES.join(', ')}`
    );
  }

  return {
    apiUrl,
    modelCacheDir:
      env['PHOTOS_DRIVE_MODEL_CACHE_DIR'] ||
      path.join(cacheHome, 'photos-drive', 'models'),
    clipModel: env['PHOTOS_DRIVE_CLIP_MODEL'] || DEFAULT_CLIP_MODEL,
    clipDtype: clipDtype as Config['clipDtype'],
    openBrowser: !['0', 'false', 'no'].includes(
      (env['PHOTOS_DRIVE_OPEN_BROWSER'] || '').toLowerCase()
    )
  };
}

/**
 * Validates the Web API URL. Plain HTTP is only allowed for localhost so that
 * tokens are never sent unencrypted over the network.
 */
function parseApiUrl(rawUrl: string | undefined): string {
  if (!rawUrl) {
    throw new ConfigError(
      'PHOTOS_DRIVE_API_URL is not set. Set it to your Photos Drive Web API URL (e.g. https://photos-drive-api.example.com).'
    );
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ConfigError(`PHOTOS_DRIVE_API_URL is not a valid URL: ${rawUrl}`);
  }

  const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(
    url.hostname
  );
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost)) {
    throw new ConfigError(
      'PHOTOS_DRIVE_API_URL must use https:// (http:// is only allowed for localhost)'
    );
  }

  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}
