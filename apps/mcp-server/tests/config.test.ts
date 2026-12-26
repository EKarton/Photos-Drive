import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_CLIP_MODEL, loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('loads stdio defaults when only PHOTOS_DRIVE_API_URL is set', () => {
    const config = loadConfig(
      { PHOTOS_DRIVE_API_URL: 'https://api.example.com///' },
      '/Users/tester'
    );

    expect(config).toEqual({
      transport: 'stdio',
      apiUrl: 'https://api.example.com',
      modelCacheDir: path.join(
        '/Users/tester',
        '.cache',
        'photos-drive',
        'models'
      ),
      clipModel: DEFAULT_CLIP_MODEL,
      clipDtype: 'fp32',
      openBrowser: true
    });
  });

  it('throws ConfigError when optional env vars are empty strings', () => {
    const optionalKeys = [
      'XDG_CACHE_HOME',
      'PHOTOS_DRIVE_MODEL_CACHE_DIR',
      'PHOTOS_DRIVE_CLIP_MODEL',
      'PHOTOS_DRIVE_CLIP_DTYPE',
      'PHOTOS_DRIVE_OPEN_BROWSER'
    ];

    for (const key of optionalKeys) {
      expect(() =>
        loadConfig(
          { PHOTOS_DRIVE_API_URL: 'https://api.example.com', [key]: '' },
          '/Users/tester'
        )
      ).toThrow(ConfigError);
    }
  });

  it('respects XDG_CACHE_HOME and custom overrides in stdio mode', () => {
    const config = loadConfig(
      {
        PHOTOS_DRIVE_API_URL: 'http://localhost:3000/subpath/',
        XDG_CACHE_HOME: '/tmp/xdg-cache',
        PHOTOS_DRIVE_CLIP_MODEL: 'custom/clip',
        PHOTOS_DRIVE_CLIP_DTYPE: 'q8',
        PHOTOS_DRIVE_OPEN_BROWSER: 'FALSE'
      },
      '/Users/tester'
    );

    expect(config).toEqual({
      transport: 'stdio',
      apiUrl: 'http://localhost:3000/subpath',
      modelCacheDir: path.join('/tmp/xdg-cache', 'photos-drive', 'models'),
      clipModel: 'custom/clip',
      clipDtype: 'q8',
      openBrowser: false
    });
  });

  it('allows explicit PHOTOS_DRIVE_MODEL_CACHE_DIR, 127.0.0.1 HTTP, and boolean variants', () => {
    const config = loadConfig(
      {
        PHOTOS_DRIVE_API_URL: 'http://127.0.0.1:3000',
        PHOTOS_DRIVE_MODEL_CACHE_DIR: '/var/tmp/models',
        PHOTOS_DRIVE_OPEN_BROWSER: 'yes'
      },
      '/Users/tester'
    );

    expect(config.transport).toBe('stdio');
    expect(config.apiUrl).toBe('http://127.0.0.1:3000');
    expect(config.modelCacheDir).toBe('/var/tmp/models');
    if (config.transport === 'stdio') {
      expect(config.openBrowser).toBe(true);
    }
  });

  it('loads hosted HTTP config with defaults and normalized PEM newlines', () => {
    const config = loadConfig(
      {
        PHOTOS_DRIVE_API_URL: 'https://api.example.com',
        PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
        PHOTOS_DRIVE_MCP_PUBLIC_URL: 'https://mcp.example.com/',
        PHOTOS_DRIVE_JWT_PUBLIC_KEY:
          '-----BEGIN PUBLIC KEY-----\\nabc\\n-----END PUBLIC KEY-----',
        PHOTOS_DRIVE_MCP_OAUTH_SECRET: '0123456789abcdef0123456789abcdef'
      },
      '/Users/tester'
    );

    expect(config).toEqual({
      transport: 'http',
      apiUrl: 'https://api.example.com',
      modelCacheDir: path.join(
        '/Users/tester',
        '.cache',
        'photos-drive',
        'models'
      ),
      clipModel: DEFAULT_CLIP_MODEL,
      clipDtype: 'fp32',
      port: 3001,
      httpHost: '127.0.0.1',
      publicUrl: 'https://mcp.example.com',
      jwtPublicKey: '-----BEGIN PUBLIC KEY-----\nabc\n-----END PUBLIC KEY-----',
      oauthSecret: '0123456789abcdef0123456789abcdef',
      trustProxyHops: 1,
      allowedHosts: ['mcp.example.com'],
      allowedRedirectOrigins: []
    });
  });

  it('respects custom HTTP host, port, allowedHosts, and allowedRedirectOrigins', () => {
    const config = loadConfig(
      {
        PHOTOS_DRIVE_API_URL: 'https://api.example.com',
        PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
        PHOTOS_DRIVE_MCP_HOST: '0.0.0.0',
        PORT: '8080',
        PHOTOS_DRIVE_MCP_PUBLIC_URL: 'https://mcp.example.com',
        PHOTOS_DRIVE_JWT_PUBLIC_KEY: 'pem-key',
        PHOTOS_DRIVE_MCP_OAUTH_SECRET: '0123456789abcdef0123456789abcdef',
        PHOTOS_DRIVE_TRUST_PROXY_HOPS: '2',
        PHOTOS_DRIVE_MCP_ALLOWED_HOSTS: 'mcp.example.com, localhost',
        PHOTOS_DRIVE_MCP_ALLOWED_REDIRECT_ORIGINS:
          'https://claude.ai, https://chatgpt.com'
      },
      '/Users/tester'
    );

    expect(config.transport).toBe('http');
    if (config.transport === 'http') {
      expect(config.port).toBe(8080);
      expect(config.httpHost).toBe('0.0.0.0');
      expect(config.trustProxyHops).toBe(2);
      expect(config.allowedHosts).toEqual(['mcp.example.com', 'localhost']);
      expect(config.allowedRedirectOrigins).toEqual([
        'https://claude.ai',
        'https://chatgpt.com'
      ]);
    }
  });

  it('throws ConfigError when HTTP mode is missing required public URL, JWT key, or OAuth secret', () => {
    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
          PHOTOS_DRIVE_JWT_PUBLIC_KEY: 'pem-key',
          PHOTOS_DRIVE_MCP_OAUTH_SECRET: '0123456789abcdef0123456789abcdef'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
          PHOTOS_DRIVE_MCP_PUBLIC_URL: 'https://mcp.example.com',
          PHOTOS_DRIVE_MCP_OAUTH_SECRET: '0123456789abcdef0123456789abcdef'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
          PHOTOS_DRIVE_MCP_PUBLIC_URL: 'https://mcp.example.com',
          PHOTOS_DRIVE_JWT_PUBLIC_KEY: 'pem-key'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
          PHOTOS_DRIVE_MCP_PUBLIC_URL: 'https://mcp.example.com',
          PHOTOS_DRIVE_JWT_PUBLIC_KEY: 'pem-key',
          PHOTOS_DRIVE_MCP_OAUTH_SECRET: 'too-short'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);
  });

  it('throws ConfigError for invalid HTTP public URL or allowed redirect origins', () => {
    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
          PHOTOS_DRIVE_MCP_PUBLIC_URL: 'https://mcp.example.com?foo=bar',
          PHOTOS_DRIVE_JWT_PUBLIC_KEY: 'pem-key',
          PHOTOS_DRIVE_MCP_OAUTH_SECRET: '0123456789abcdef0123456789abcdef'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
          PHOTOS_DRIVE_MCP_PUBLIC_URL: 'https://mcp.example.com',
          PHOTOS_DRIVE_JWT_PUBLIC_KEY: 'pem-key',
          PHOTOS_DRIVE_MCP_OAUTH_SECRET: '0123456789abcdef0123456789abcdef',
          PHOTOS_DRIVE_MCP_ALLOWED_REDIRECT_ORIGINS: 'http://insecure.com'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_MCP_TRANSPORT: 'http',
          PHOTOS_DRIVE_MCP_PUBLIC_URL: 'https://mcp.example.com',
          PHOTOS_DRIVE_JWT_PUBLIC_KEY: 'pem-key',
          PHOTOS_DRIVE_MCP_OAUTH_SECRET: '0123456789abcdef0123456789abcdef',
          PHOTOS_DRIVE_MCP_ALLOWED_REDIRECT_ORIGINS: 'not-a-url'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);
  });

  it('throws ConfigError when PHOTOS_DRIVE_API_URL is missing or empty', () => {
    expect(() => loadConfig({}, '/Users/tester')).toThrow(ConfigError);
    expect(() =>
      loadConfig({ PHOTOS_DRIVE_API_URL: '' }, '/Users/tester')
    ).toThrow(ConfigError);
  });

  it('throws ConfigError when PHOTOS_DRIVE_API_URL is malformed', () => {
    expect(() =>
      loadConfig({ PHOTOS_DRIVE_API_URL: 'not a url' }, '/Users/tester')
    ).toThrow(ConfigError);
  });

  it('throws ConfigError for non-localhost plain HTTP URL', () => {
    expect(() =>
      loadConfig(
        { PHOTOS_DRIVE_API_URL: 'http://api.example.com' },
        '/Users/tester'
      )
    ).toThrow(ConfigError);
  });

  it('throws ConfigError for unsupported clip dtype or invalid boolean', () => {
    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_CLIP_DTYPE: 'bogus'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig(
        {
          PHOTOS_DRIVE_API_URL: 'https://api.example.com',
          PHOTOS_DRIVE_OPEN_BROWSER: 'flase'
        },
        '/Users/tester'
      )
    ).toThrow(ConfigError);
  });
});
