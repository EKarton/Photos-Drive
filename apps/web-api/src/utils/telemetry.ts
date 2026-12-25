import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { AppConfig } from '../app_config';

let sdk: NodeSDK | undefined;

/**
 * Initializes OpenTelemetry using the given {@link AppConfig} (along with
 * standard `OTEL_*` environment variables such as `OTEL_EXPORTER_OTLP_HEADERS`)
 * when `appConfig.otelExporterEndpoint` is set.
 *
 * Must be called before Express, MongoDB, or Pino are imported so module
 * instrumentations can hook them.
 */
export function initTelemetry(appConfig: AppConfig): NodeSDK | undefined {
  if (!appConfig.otelExporterEndpoint.trim()) {
    return undefined;
  }

  sdk = new NodeSDK({
    serviceName: appConfig.otelServiceName,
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
