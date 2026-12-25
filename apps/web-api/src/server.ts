import Cluster from 'cluster';
import OS from 'os';
import Process from 'process';
import dotenv from 'dotenv';
import { initTelemetry, shutdownTelemetry } from './utils/telemetry';

dotenv.config();

// Initialize OpenTelemetry in worker processes before Express, MongoDB, or Pino
// are imported so module instrumentations can hook them.
if (!Cluster.isPrimary) {
  initTelemetry();
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { App } = require('./app') as typeof import('./app');
const { default: logger } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('./utils/logger') as typeof import('./utils/logger');

let numRetries = 3;

if (Cluster.isPrimary) {
  const numForks = Number(process.env.NUM_FORKS) || OS.cpus().length;

  for (let i = 0; i < numForks; i++) {
    Cluster.fork();
  }

  // Fork the server again if it dies
  Cluster.on('exit', (_worker) => {
    logger.info('A worker has died!');
    numRetries--;

    if (numRetries > 0) {
      logger.info('Relaunching worker again');
      Cluster.fork();
    } else {
      logger.info('Not launching worker again');
    }
  });
} else {
  logger.info(`Child process #${Process.pid} spawned`);

  const app = new App();
  void app.run();

  let isShuttingDown = false;
  const shutdown = async () => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    logger.info('Shutting down web api...');
    await app.shutdown();
    await shutdownTelemetry();
  };

  process.on('SIGINT', async () => {
    await shutdown();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    await shutdown();
    process.exit(0);
  });
}
