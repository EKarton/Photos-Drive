import http from 'node:http';

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/** Escapes HTML special characters to prevent XSS in callback pages. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char]!);
}

/** Renders the HTML page displayed in the browser after the OAuth loopback redirect. */
export function renderCallbackPageHtml(title: string, message: string): string {
  return [
    '<!doctype html>',
    '<html>',
    '  <head>',
    '    <meta charset="utf-8">',
    `    <title>${escapeHtml(title)}</title>`,
    '    <style>',
    '      body { font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }',
    '      main { max-width: 32rem; text-align: center; padding: 1.5rem; }',
    '    </style>',
    '  </head>',
    '  <body>',
    '    <main>',
    `      <h1>${escapeHtml(title)}</h1>`,
    `      <p>${escapeHtml(message)}</p>`,
    '    </main>',
    '  </body>',
    '</html>'
  ].join('\n');
}

/** Writes the OAuth loopback callback HTML response with strict security headers. */
export function sendCallbackPage(
  res: http.ServerResponse,
  status: number,
  title: string,
  message: string
): void {
  res
    .writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"
    })
    .end(renderCallbackPageHtml(title, message));
}
