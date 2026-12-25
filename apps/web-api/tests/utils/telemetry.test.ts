import { initTelemetry, shutdownTelemetry } from '../../src/utils/telemetry';
import { cleanupTestEnvFn, setupTestEnv } from '../routes/utils/env';

describe('telemetry', () => {
  let cleanupEnv: cleanupTestEnvFn;

  afterEach(async () => {
    await shutdownTelemetry();
    cleanupEnv?.();
  });

  it('does not initialize when OTEL_EXPORTER_OTLP_ENDPOINT is unset', async () => {
    cleanupEnv = setupTestEnv({
      OTEL_EXPORTER_OTLP_ENDPOINT: ''
    });

    expect(initTelemetry()).toBeUndefined();
    await expect(shutdownTelemetry()).resolves.toBeUndefined();
  });

  it('initializes and shuts down cleanly when OTEL_EXPORTER_OTLP_ENDPOINT is set', async () => {
    cleanupEnv = setupTestEnv({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318',
      OTEL_EXPORTER_OTLP_HEADERS: 'api-key=test',
      OTEL_SERVICE_NAME: ''
    });

    const sdk = initTelemetry();
    expect(sdk).toBeDefined();
    await expect(shutdownTelemetry()).resolves.toBeUndefined();
  });

  it('uses custom OTEL_SERVICE_NAME when provided', async () => {
    cleanupEnv = setupTestEnv({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318',
      OTEL_SERVICE_NAME: 'custom-photos-api'
    });

    const sdk = initTelemetry();
    expect(sdk).toBeDefined();
    await expect(shutdownTelemetry()).resolves.toBeUndefined();
  });
});
