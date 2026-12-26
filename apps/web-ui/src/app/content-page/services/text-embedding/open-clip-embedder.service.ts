import { inject, Injectable, InjectionToken, OnDestroy } from '@angular/core';
import { defer, Observable, of, tap, throwError } from 'rxjs';

import { NAVIGATOR, WINDOW } from '../../../app.tokens';
import {
  ClipWorkerClient,
  WorkerPort,
  WorkerTerminationReason,
} from './clip-worker-client';
import { MODEL_NAME } from './open-clip-embedder.protocol';

export { MODEL_NAME };

const MOBILE_USER_AGENT_PATTERN =
  /Android|iPhone|iPad|iPod|Opera Mini|IEMobile|WPDesktop/i;

export const DEFAULT_GRACEFUL_DISPOSE_TIMEOUT_MS = 1000;
export const DEFAULT_MAX_CONSECUTIVE_CRASHES = 2;

/** Thrown when the CLIP worker crashes repeatedly and the circuit breaker trips. */
export class ClipEmbedderUnavailableError extends Error {
  constructor(crashCount: number) {
    super(
      `CLIP text embedder disabled after ${crashCount} consecutive worker crashes. Do not retry this tool.`,
    );
    this.name = 'ClipEmbedderUnavailableError';
  }
}

export interface ClipEmbedderConfig {
  readonly createWorker: () => WorkerPort;
  readonly gracefulDisposeTimeoutMs: number;
  readonly maxConsecutiveCrashes: number;
}

export const DEFAULT_CLIP_EMBEDDER_CONFIG: ClipEmbedderConfig = {
  createWorker: () =>
    new Worker(new URL('./open-clip-embedder.worker', import.meta.url), {
      type: 'module',
    }),
  gracefulDisposeTimeoutMs: DEFAULT_GRACEFUL_DISPOSE_TIMEOUT_MS,
  maxConsecutiveCrashes: DEFAULT_MAX_CONSECUTIVE_CRASHES,
};

export const CLIP_EMBEDDER_CONFIG = new InjectionToken<ClipEmbedderConfig>(
  'ClipEmbedderConfig',
  {
    providedIn: 'root',
    factory: () => DEFAULT_CLIP_EMBEDDER_CONFIG,
  },
);

/**
 * Runs CLIP text embeddings inside an isolated Web Worker, preloading on login when eligible
 * and reclaiming WASM/WebGPU memory synchronously on tab close (`pagehide`) or destroy.
 */
@Injectable({ providedIn: 'root' })
export class OpenClipEmbedderService implements OnDestroy {
  private readonly navigator = inject(NAVIGATOR);
  private readonly window = inject(WINDOW);
  private readonly config = inject(CLIP_EMBEDDER_CONFIG);

  private activeClient: ClipWorkerClient | null = null;
  private disposingClient: ClipWorkerClient | null = null;
  private consecutiveCrashes = 0;

  private readonly handlePageHide = (): void => {
    this.terminateWorker();
  };

  constructor() {
    this.window.addEventListener('pagehide', this.handlePageHide);
  }

  isEnabled(): boolean {
    return !MOBILE_USER_AGENT_PATTERN.test(this.navigator.userAgent);
  }

  /** Preloads the CLIP model in the background Web Worker when the device is eligible. */
  preload(): void {
    if (!this.isEnabled()) {
      console.warn('Skipping model load due to low RAM or mobile device.');
      return;
    }

    if (this.isCircuitOpen || this.activeClient) {
      return;
    }

    this.terminateDisposingClient();
    this.getOrCreateClient().preload();
  }

  /** Gets the L2-normalized CLIP text embedding for a particular query. */
  getTextEmbedding(text: string): Observable<Float32Array | null> {
    if (!this.isEnabled()) {
      console.warn('Skipping model load due to low RAM or mobile device.');
      return of(null);
    }

    return defer(() => {
      if (this.isCircuitOpen) {
        return throwError(
          () => new ClipEmbedderUnavailableError(this.consecutiveCrashes),
        );
      }

      this.terminateDisposingClient();
      return this.getOrCreateClient()
        .embed(text)
        .pipe(
          tap(() => {
            this.consecutiveCrashes = 0;
          }),
        );
    });
  }

  /** Gracefully releases ONNX sessions and WebGPU resources in the worker, then terminates it. */
  dispose(): void {
    if (!this.activeClient) {
      return;
    }

    const client = this.activeClient;
    this.activeClient = null;
    this.disposingClient = client;
    client.disposeGracefully(this.config.gracefulDisposeTimeoutMs);
  }

  /** Immediately terminates any active or disposing worker to reclaim memory synchronously. */
  terminateWorker(): void {
    this.terminateDisposingClient();

    const client = this.activeClient;
    this.activeClient = null;
    client?.terminate();
  }

  ngOnDestroy(): void {
    this.window.removeEventListener('pagehide', this.handlePageHide);
    this.terminateWorker();
  }

  private get isCircuitOpen(): boolean {
    return this.consecutiveCrashes >= this.config.maxConsecutiveCrashes;
  }

  private getOrCreateClient(): ClipWorkerClient {
    if (!this.activeClient) {
      const client = new ClipWorkerClient(this.config.createWorker(), {
        whenTerminated: (reason) => this.handleClientTerminated(client, reason),
      });
      this.activeClient = client;
    }
    return this.activeClient;
  }

  private handleClientTerminated(
    client: ClipWorkerClient,
    reason: WorkerTerminationReason,
  ): void {
    if (reason === 'crashed') {
      this.consecutiveCrashes += 1;
    }

    if (this.activeClient === client) {
      this.activeClient = null;
    } else if (this.disposingClient === client) {
      this.disposingClient = null;
    }
  }

  private terminateDisposingClient(): void {
    const client = this.disposingClient;
    this.disposingClient = null;
    client?.terminate();
  }
}
