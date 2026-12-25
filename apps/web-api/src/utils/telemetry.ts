import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { NodeSDK } from '@opentelemetry/sdk-node';

let sdk: NodeSDK | undefined;

/**
 * Initializes OpenTelemetry using standard `OTEL_*` environment variables
 * (e.g. `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`,
 * `OTEL_SERVICE_NAME`) when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.
 *
 * Must be called before Express, MongoDB, or Pino are imported so module
 * instrumentations can hook them.
 */
export function initTelemetry(): NodeSDK | undefined {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()) {
    return undefined;
  }

  sdk = new NodeSDK({
    serviceName: process.env.OTEL_SERVICE_NAME || 'photos-drive-web-api',
    logRecordProcessors: [],
    instrumentations: [
      new HttpInstrumentation(),
      new ExpressInstrumentation(),
      new MongoDBInstrumentation(),
      new PinoInstrumentation(),
      new RuntimeNodeInstrumentation()
    ]
  });

  sdk.start();
  return sdk;
}

/** Shuts down the active OpenTelemetry SDK, if initialized. */
export async function shutdownTelemetry(): Promise<void> {
  await sdk?.shutdown();
  sdk = undefined;
}
