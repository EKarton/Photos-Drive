import { execFile } from 'node:child_process';

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Opens an HTTP(S) URL in the user's default browser. */
export interface BrowserOpener {
  open(rawUrl: string): boolean;
}

/**
 * Safely opens an HTTP(S) URL in the user's default browser without invoking a
 * shell. Only accepts https:// or loopback http:// URLs.
 */
export class SystemBrowserOpener implements BrowserOpener {
  private readonly platform: NodeJS.Platform;
  private readonly execFileFn: typeof execFile;

  constructor(
    platform: NodeJS.Platform = process.platform,
    execFileFn: typeof execFile = execFile
  ) {
    this.platform = platform;
    this.execFileFn = execFileFn;
  }

  open(rawUrl: string): boolean {
    const parsed = parseSafeBrowserUrl(rawUrl);
    if (!parsed) {
      return false;
    }

    const url = parsed.toString();
    if (this.platform === 'darwin') {
      return this.runCommand('open', [url]);
    } else if (this.platform === 'win32') {
      return this.runCommand('rundll32', ['url.dll,FileProtocolHandler', url]);
    } else {
      return this.runCommand('xdg-open', [url]);
    }
  }

  private runCommand(command: string, args: string[]): boolean {
    try {
      const child = this.execFileFn(command, args, (error) => {
        if (error) {
          console.error(
            `Could not open browser automatically (${error.message}). Open the sign-in URL manually.`
          );
        }
      });
      child.unref();
      return true;
    } catch {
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
