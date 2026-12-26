import { describe, expect, it } from 'vitest';
import {
  escapeHtml,
  renderCallbackPageHtml
} from '../../src/auth/callbackPage.js';

describe('callbackPage', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml(`<script>"alert('x') & y"</script>`)).toBe(
      '&lt;script&gt;&quot;alert(&#39;x&#39;) &amp; y&quot;&lt;/script&gt;'
    );
  });

  it('renders an escaped HTML document with title and message', () => {
    const html = renderCallbackPageHtml('Signed in', 'Close <this> tab.');

    expect(html).toContain('<title>Signed in</title>');
    expect(html).toContain('<h1>Signed in</h1>');
    expect(html).toContain('<p>Close &lt;this&gt; tab.</p>');
  });
});
