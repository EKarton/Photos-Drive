import Cluster from 'cluster';
import dotenv from 'dotenv';
import { getAppConfig } from './app_config';
import { initTelemetry } from './utils/telemetry';

dotenv.config();

// Initialize OpenTelemetry in worker processes before Express, MongoDB, or Pino
// are imported so module instrumentations can hook them.
if (!Cluster.isPrimary) {
  const config = getAppConfig();
  initTelemetry({
    serviceName: config.otelServiceName,
    serviceVersion: config.otelServiceVersion,
    endpoint: config.otelExporterEndpoint,
    headers: config.otelExporterHeaders
  });
}
