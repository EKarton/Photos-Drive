import { execFile } from 'node:child_process';

export type BrowserOpener = (url: string) => boolean;

/**
 * Safely opens an HTTP(S) URL in the user's default browser without invoking a
 * shell. Only accepts https:// or loopback http:// URLs.
 */
export function openInBrowser(
  rawUrl: string,
  platform: NodeJS.Platform = process.platform,
  execFileFn: typeof execFile = execFile
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const isLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(
    parsed.hostname
  );
  if (
    parsed.protocol !== 'https:' &&
    !(parsed.protocol === 'http:' && isLocalhost)
  ) {
    return false;
  }

  let command: string;
  let args: string[];

  if (platform === 'darwin') {
    command = 'open';
    args = [parsed.toString()];
  } else if (platform === 'win32') {
    command = 'rundll32';
    args = ['url.dll,FileProtocolHandler', parsed.toString()];
  } else {
    command = 'xdg-open';
    args = [parsed.toString()];
  }

  try {
    const child = execFileFn(command, args, (error) => {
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
