import { getAppConfig } from '../../src/app_config';
import { initTelemetry, shutdownTelemetry } from '../../src/utils/telemetry';
import { fakeAuthEnv } from '../routes/utils/auth';
import { cleanupTestEnvFn, setupTestEnv } from '../routes/utils/env';

describe('telemetry', () => {
  let cleanupEnv: cleanupTestEnvFn;

  afterEach(async () => {
    await shutdownTelemetry();
    cleanupEnv?.();
  });

  it('does not initialize when otelExporterEndpoint is empty', async () => {
    cleanupEnv = setupTestEnv({
      ...fakeAuthEnv,
      OTEL_SERVICE_NAME: undefined,
      OTEL_EXPORTER_OTLP_ENDPOINT: undefined
    });

    const config = getAppConfig();
    expect(config.otelServiceName).toBe('photos-drive-web-api');
    expect(config.otelExporterEndpoint).toBe('');
    expect(initTelemetry(config)).toBeUndefined();
    await expect(shutdownTelemetry()).resolves.toBeUndefined();
  });

  it('initializes and shuts down cleanly when otelExporterEndpoint is set', async () => {
    cleanupEnv = setupTestEnv({
      ...fakeAuthEnv,
      OTEL_SERVICE_NAME: 'custom-photos-api',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318',
      OTEL_EXPORTER_OTLP_HEADERS: 'api-key=test',
      OTEL_EXPORTER_OTLP_TIMEOUT: '100'
    });

    const config = getAppConfig();
    expect(config.otelServiceName).toBe('custom-photos-api');
    expect(config.otelExporterEndpoint).toBe('http://localhost:4318');

    const sdk = initTelemetry(config);
    expect(sdk).toBeDefined();
    await expect(shutdownTelemetry()).resolves.toBeUndefined();
  });
});
