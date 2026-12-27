import './instrumentation';
import Cluster from 'cluster';
import Process from 'process';
import { App } from './app';
import logger from './utils/logger';
import { parseNumForks } from './utils/numForks';
import { shutdownTelemetry } from './utils/telemetry';

let numRetries = 3;

if (Cluster.isPrimary) {
  const numForks = parseNumForks(process.env.NUM_FORKS);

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
