import { context, metrics, propagation, trace } from '@opentelemetry/api';
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator
} from '@opentelemetry/core';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import {
  defaultResource,
  resourceFromAttributes
} from '@opentelemetry/resources';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION
} from '@opentelemetry/semantic-conventions';

/** Represents OpenTelemetry telemetry configuration. */
export type TelemetryConfig = {
  /** The OpenTelemetry service name. */
  serviceName: string;

  /** The OpenTelemetry service version. */
  serviceVersion: string;

  /** The OTLP HTTP endpoint URL. Telemetry is disabled when empty. */
  endpoint: string;

  /** Comma-separated OTLP headers in the form `key=value,key=value`. */
  headers: string;
};

/** Async shutdown function returned by {@link initTelemetry}. */
export type TelemetryShutdownFn = () => Promise<void>;

const METRIC_EXPORT_INTERVAL_MS = 30_000;

const noopShutdown: TelemetryShutdownFn = async () => {};

let activeShutdown: TelemetryShutdownFn = noopShutdown;

/**
 * Shuts down the most recently initialized OpenTelemetry SDK, if any.
 */
export async function shutdownTelemetry(): Promise<void> {
  const fn = activeShutdown;
  activeShutdown = noopShutdown;
  await fn();
}

/**
 * Parses comma-separated `key=value` OTLP header pairs into a header map.
 * Malformed entries without `=` or with an empty key are ignored.
 */
export function parseHeaders(headers: string): Record<string, string> {
  if (!headers.trim()) {
    return {};
  }

  const entries: [string, string][] = [];
  for (const pair of headers.split(',')) {
    const separatorIndex = pair.indexOf('=');
    if (separatorIndex === -1) {
      continue;
    }

    const key = pair.slice(0, separatorIndex).trim();
    const value = pair.slice(separatorIndex + 1).trim();
    if (key) {
      entries.push([key, value]);
    }
  }

  return Object.fromEntries(entries);
}

/**
 * Builds the full OTLP HTTP endpoint URL for a given signal path
 * (e.g. `/v1/traces` or `/v1/metrics`), avoiding duplicate suffixes.
 */
export function buildSignalEndpoint(
  endpoint: string,
  signalPath: string
): string {
  let normalized = endpoint.trim();
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }

  if (normalized.endsWith(signalPath)) {
    return normalized;
  }

  return `${normalized}${signalPath}`;
}

/**
 * Initializes OpenTelemetry OTLP HTTP exporters for traces and metrics along
 * with HTTP, Express, MongoDB, Pino, and Node.js runtime instrumentations.
 *
 * Must be called before Express, MongoDB, or Pino are imported so module
 * instrumentations can hook them.
 *
 * Returns a shutdown function that flushes telemetry and tears down the SDK.
 */
export function initTelemetry(cfg: TelemetryConfig): TelemetryShutdownFn {
  if (!cfg.endpoint.trim()) {
    activeShutdown = noopShutdown;
    return activeShutdown;
  }

  const headers = parseHeaders(cfg.headers);
  const traceExporter = new OTLPTraceExporter({
    url: buildSignalEndpoint(cfg.endpoint, '/v1/traces'),
    headers
  });
  const metricExporter = new OTLPMetricExporter({
    url: buildSignalEndpoint(cfg.endpoint, '/v1/metrics'),
    headers
  });

  const resource = defaultResource().merge(
    resourceFromAttributes({
      [ATTR_SERVICE_NAME]: cfg.serviceName,
      [ATTR_SERVICE_VERSION]: cfg.serviceVersion
    })
  );

  const instrumentations = [
    new HttpInstrumentation(),
    new ExpressInstrumentation(),
    new MongoDBInstrumentation(),
    new PinoInstrumentation(),
    new RuntimeNodeInstrumentation()
  ];

  const sdk = new NodeSDK({
    serviceName: cfg.serviceName,
    resource,
    traceExporter,
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: metricExporter,
        exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS
      })
    ],
    logRecordProcessors: [],
    textMapPropagator: new CompositePropagator({
      propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()]
    }),
    instrumentations
  });

  sdk.start();

  const shutdown: TelemetryShutdownFn = async () => {
    for (const instrumentation of instrumentations) {
      instrumentation.disable();
    }
    await sdk.shutdown();
    trace.disable();
    metrics.disable();
    propagation.disable();
    context.disable();
  };

  activeShutdown = shutdown;
  return shutdown;
}
