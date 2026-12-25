import { metrics, trace } from '@opentelemetry/api';
import { getAppConfig } from '../../src/app_config';
import {
  buildSignalEndpoint,
  initTelemetry,
  parseHeaders,
  shutdownTelemetry
} from '../../src/utils/telemetry';
import { fakeAuthEnv } from '../routes/utils/auth';
import { cleanupTestEnvFn, setupTestEnv } from '../routes/utils/env';

describe('telemetry', () => {
  describe('parseHeaders', () => {
    it('returns an empty object for empty or whitespace-only headers', () => {
      expect(parseHeaders('')).toEqual({});
      expect(parseHeaders('   ')).toEqual({});
    });

    it('parses comma-separated key=value pairs and trims whitespace', () => {
      expect(parseHeaders('api-key=secret, other = value ')).toEqual({
        'api-key': 'secret',
        other: 'value'
      });
    });

    it('preserves = characters inside header values', () => {
      expect(parseHeaders('authorization=Basic abc=def==')).toEqual({
        authorization: 'Basic abc=def=='
      });
    });

    it('ignores malformed entries without = or with an empty key', () => {
      expect(parseHeaders('invalid-header,=no-key,valid=ok')).toEqual({
        valid: 'ok'
      });
    });
  });

  describe('buildSignalEndpoint', () => {
    it('appends the signal path to a base endpoint', () => {
      expect(
        buildSignalEndpoint('https://otlp.nr-data.net', '/v1/traces')
      ).toBe('https://otlp.nr-data.net/v1/traces');
      expect(
        buildSignalEndpoint('https://otlp.nr-data.net/', '/v1/metrics')
      ).toBe('https://otlp.nr-data.net/v1/metrics');
      expect(
        buildSignalEndpoint('http://localhost:4318///', '/v1/traces')
      ).toBe('http://localhost:4318/v1/traces');
    });

    it('does not duplicate the signal path if already present', () => {
      expect(
        buildSignalEndpoint('http://localhost:4318/v1/traces', '/v1/traces')
      ).toBe('http://localhost:4318/v1/traces');
      expect(
        buildSignalEndpoint('http://localhost:4318/v1/metrics/', '/v1/metrics')
      ).toBe('http://localhost:4318/v1/metrics');
    });
  });

  describe('initTelemetry', () => {
    it('returns a no-op shutdown function when endpoint is empty', async () => {
      const shutdown = initTelemetry({
        serviceName: 'test-service',
        serviceVersion: '1.0.0',
        endpoint: '',
        headers: ''
      });

      await expect(shutdown()).resolves.toBeUndefined();
      expect(trace.getTracerProvider()).toBeDefined();
    });

    it('initializes and shuts down cleanly with invalid header format', async () => {
      const shutdown = initTelemetry({
        serviceName: 'test-service',
        serviceVersion: '1.0.0',
        endpoint: 'http://localhost:4318',
        headers: 'invalid-header-format'
      });

      expect(trace.getTracerProvider()).toBeDefined();
      expect(metrics.getMeterProvider()).toBeDefined();
      await expect(shutdown()).resolves.toBeUndefined();
    });

    it('initializes and shuts down cleanly with valid endpoint and headers', async () => {
      const shutdown = initTelemetry({
        serviceName: 'test-service',
        serviceVersion: '1.2.3',
        endpoint: 'http://localhost:4318',
        headers: 'api-key=test,other=value'
      });

      expect(trace.getTracerProvider()).toBeDefined();
      expect(metrics.getMeterProvider()).toBeDefined();
      await expect(shutdown()).resolves.toBeUndefined();
    });

    it('shuts down the active SDK via shutdownTelemetry and is safe to call repeatedly', async () => {
      initTelemetry({
        serviceName: 'test-service',
        serviceVersion: '1.2.3',
        endpoint: 'http://localhost:4318',
        headers: ''
      });

      await expect(shutdownTelemetry()).resolves.toBeUndefined();
      await expect(shutdownTelemetry()).resolves.toBeUndefined();
    });
  });

  describe('getAppConfig OpenTelemetry settings', () => {
    let cleanupEnv: cleanupTestEnvFn;

    afterEach(() => {
      cleanupEnv?.();
    });

    it('uses default OpenTelemetry values when OTEL env vars are unset', () => {
      cleanupEnv = setupTestEnv({
        ...fakeAuthEnv,
        OTEL_SERVICE_NAME: undefined,
        OTEL_SERVICE_VERSION: undefined,
        OTEL_EXPORTER_OTLP_ENDPOINT: undefined,
        OTEL_EXPORTER_OTLP_HEADERS: undefined
      });

      const config = getAppConfig();
      expect(config.otelServiceName).toBe('photos-drive-web-api');
      expect(config.otelServiceVersion).toBe('1.0.0');
      expect(config.otelExporterEndpoint).toBe('');
      expect(config.otelExporterHeaders).toBe('');
    });

    it('reads custom OpenTelemetry values from env vars', () => {
      cleanupEnv = setupTestEnv({
        ...fakeAuthEnv,
        OTEL_SERVICE_NAME: 'custom-web-api',
        OTEL_SERVICE_VERSION: '2.0.0',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp.nr-data.net',
        OTEL_EXPORTER_OTLP_HEADERS: 'api-key=secret'
      });

      const config = getAppConfig();
      expect(config.otelServiceName).toBe('custom-web-api');
      expect(config.otelServiceVersion).toBe('2.0.0');
      expect(config.otelExporterEndpoint).toBe('https://otlp.nr-data.net');
      expect(config.otelExporterHeaders).toBe('api-key=secret');
    });
  });
});
