import { inject, Injectable, InjectionToken, OnDestroy } from '@angular/core';
import { defer, Observable, of } from 'rxjs';

import { NAVIGATOR, WINDOW } from '../../../app.tokens';
import { ClipWorkerClient, WorkerPort } from './clip-worker-client';
import { MODEL_NAME } from './open-clip-embedder.protocol';

export { MODEL_NAME };

const MOBILE_USER_AGENT_PATTERN =
  /Android|iPhone|iPad|iPod|Opera Mini|IEMobile|WPDesktop/i;

export interface ClipEmbedderConfig {
  readonly createWorker: () => WorkerPort;
  readonly idleDisposeMs: number;
  readonly gracefulDisposeTimeoutMs: number;
}

export const DEFAULT_CLIP_EMBEDDER_CONFIG: ClipEmbedderConfig = {
  createWorker: () =>
    new Worker(new URL('./open-clip-embedder.worker', import.meta.url), {
      type: 'module',
    }),
  idleDisposeMs: 5 * 60 * 1000,
  gracefulDisposeTimeoutMs: 1000,
};

export const CLIP_EMBEDDER_CONFIG = new InjectionToken<ClipEmbedderConfig>(
  'ClipEmbedderConfig',
  {
    providedIn: 'root',
    factory: () => DEFAULT_CLIP_EMBEDDER_CONFIG,
  },
);

/**
 * Generates L2-normalized CLIP text embeddings inside a lazily spawned Web Worker
 * and reclaims WASM/WebGPU memory on idle, tab close (`pagehide`), or destroy.
 */
@Injectable({ providedIn: 'root' })
export class OpenClipEmbedderService implements OnDestroy {
  private readonly navigator = inject(NAVIGATOR);
  private readonly window = inject(WINDOW);
  private readonly config = inject(CLIP_EMBEDDER_CONFIG);

  private activeClient: ClipWorkerClient | null = null;
  private disposingClient: ClipWorkerClient | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly handlePageHide = (): void => {
    this.terminateWorker();
  };

  constructor() {
    this.window.addEventListener('pagehide', this.handlePageHide);
  }

  isEnabled(): boolean {
    return !MOBILE_USER_AGENT_PATTERN.test(this.navigator.userAgent);
  }

  /** Gets the L2-normalized CLIP text embedding for a particular query. */
  getTextEmbedding(text: string): Observable<Float32Array | null> {
    if (!this.isEnabled()) {
      console.warn('Skipping model load due to low RAM or mobile device.');
      return of(null);
    }

    return defer(() => {
      this.clearIdleTimer();
      this.terminateDisposingClient();
      return this.getOrCreateClient().embed(text);
    });
  }

  /** Gracefully releases ONNX sessions and WebGPU resources in the worker, then terminates it. */
  dispose(): void {
    this.clearIdleTimer();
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
    this.clearIdleTimer();
    this.terminateDisposingClient();

    const client = this.activeClient;
    this.activeClient = null;
    client?.terminate();
  }

  ngOnDestroy(): void {
    this.window.removeEventListener('pagehide', this.handlePageHide);
    this.terminateWorker();
  }

  private getOrCreateClient(): ClipWorkerClient {
    if (!this.activeClient) {
      const client = new ClipWorkerClient(this.config.createWorker(), {
        whenIdle: () => this.scheduleIdleDispose(),
        whenTerminated: () => this.clearClientReference(client),
      });
      this.activeClient = client;
    }
    return this.activeClient;
  }

  private clearClientReference(client: ClipWorkerClient): void {
    if (this.activeClient === client) {
      this.activeClient = null;
      this.clearIdleTimer();
    } else if (this.disposingClient === client) {
      this.disposingClient = null;
    }
  }

  private scheduleIdleDispose(): void {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.dispose();
    }, this.config.idleDisposeMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private terminateDisposingClient(): void {
    const client = this.disposingClient;
    this.disposingClient = null;
    client?.terminate();
  }
}
