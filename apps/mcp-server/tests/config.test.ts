import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_CLIP_MODEL, loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('loads defaults when only PHOTOS_DRIVE_API_URL is set', () => {
    const config = loadConfig(
      { PHOTOS_DRIVE_API_URL: 'https://api.example.com///' },
      '/Users/tester'
    );

    expect(config).toEqual({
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

  it('treats empty-string optional env vars as unset and falls back to defaults', () => {
    const config = loadConfig(
      {
        PHOTOS_DRIVE_API_URL: 'https://api.example.com',
        XDG_CACHE_HOME: '',
        PHOTOS_DRIVE_MODEL_CACHE_DIR: '',
        PHOTOS_DRIVE_CLIP_MODEL: '',
        PHOTOS_DRIVE_CLIP_DTYPE: '',
        PHOTOS_DRIVE_OPEN_BROWSER: ''
      },
      '/Users/tester'
    );

    expect(config).toEqual({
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

  it('respects XDG_CACHE_HOME and custom overrides', () => {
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

    expect(config.apiUrl).toBe('http://127.0.0.1:3000');
    expect(config.modelCacheDir).toBe('/var/tmp/models');
    expect(config.openBrowser).toBe(true);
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
