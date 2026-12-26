import open from 'open';

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Opens an HTTP(S) URL in the user's default browser. */
export interface BrowserOpener {
  open(rawUrl: string): Promise<boolean>;
}

/**
 * Safely opens an HTTP(S) URL in the user's default browser via the `open`
 * package. Only accepts https:// or loopback http:// URLs.
 */
export class SystemBrowserOpener implements BrowserOpener {
  private readonly openFn: typeof open;

  constructor(openFn: typeof open = open) {
    this.openFn = openFn;
  }

  async open(rawUrl: string): Promise<boolean> {
    const parsed = parseSafeBrowserUrl(rawUrl);
    if (!parsed) {
      return false;
    }

    try {
      await this.openFn(parsed.toString());
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `Could not open browser automatically (${message}). Open the sign-in URL manually.`
      );
      return false;
    }
  }
}

function parseSafeBrowserUrl(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  const isAllowed =
    parsed.protocol === 'https:' ||
    (parsed.protocol === 'http:' && LOCALHOST_HOSTNAMES.has(parsed.hostname));

  return isAllowed ? parsed : null;
}
