import { inject, Injectable, InjectionToken, OnDestroy } from '@angular/core';
import { Observable, Observer, of } from 'rxjs';

import { NAVIGATOR, WINDOW } from '../../../app.tokens';
import {
  ClipEmbedderWorkerRequest,
  ClipEmbedderWorkerResponse,
  MODEL_NAME,
} from './open-clip-embedder.worker-protocol';

export { MODEL_NAME };

export const DEFAULT_IDLE_DISPOSE_MS = 5 * 60 * 1000;
export const DEFAULT_GRACEFUL_DISPOSE_TIMEOUT_MS = 1000;

export interface ClipEmbedderWorkerLike {
  postMessage: (message: ClipEmbedderWorkerRequest) => void;
  terminate: () => void;
  addEventListener: (
    type: 'message' | 'error',
    listener: EventListener,
  ) => void;
  removeEventListener: (
    type: 'message' | 'error',
    listener: EventListener,
  ) => void;
}

export type ClipEmbedderWorkerFactory = () => ClipEmbedderWorkerLike;

export const CLIP_EMBEDDER_WORKER_FACTORY =
  new InjectionToken<ClipEmbedderWorkerFactory>('ClipEmbedderWorkerFactory', {
    providedIn: 'root',
    factory: () => () =>
      new Worker(new URL('./open-clip-embedder.worker', import.meta.url), {
        type: 'module',
      }),
  });

export const CLIP_EMBEDDER_IDLE_DISPOSE_MS = new InjectionToken<number>(
  'ClipEmbedderIdleDisposeMs',
  {
    providedIn: 'root',
    factory: () => DEFAULT_IDLE_DISPOSE_MS,
  },
);

export const CLIP_EMBEDDER_GRACEFUL_DISPOSE_TIMEOUT_MS =
  new InjectionToken<number>('ClipEmbedderGracefulDisposeTimeoutMs', {
    providedIn: 'root',
    factory: () => DEFAULT_GRACEFUL_DISPOSE_TIMEOUT_MS,
  });

@Injectable({ providedIn: 'root' })
export class OpenClipEmbedderService implements OnDestroy {
  private readonly navigator = inject(NAVIGATOR);
  private readonly window = inject(WINDOW);
  private readonly createWorker = inject(CLIP_EMBEDDER_WORKER_FACTORY);
  private readonly idleDisposeMs = inject(CLIP_EMBEDDER_IDLE_DISPOSE_MS);
  private readonly gracefulDisposeTimeoutMs = inject(
    CLIP_EMBEDDER_GRACEFUL_DISPOSE_TIMEOUT_MS,
  );

  private worker: ClipEmbedderWorkerLike | null = null;
  private disposingWorker: ClipEmbedderWorkerLike | null = null;
  private nextRequestId = 0;
  private readonly pendingRequests = new Map<
    number,
    Observer<Float32Array | null>
  >();
  private idleTimerId: ReturnType<typeof setTimeout> | null = null;
  private disposeTimeoutId: ReturnType<typeof setTimeout> | null = null;

  private readonly handlePageHide = (): void => {
    this.terminateWorker();
  };

  private readonly handleWorkerMessage = (event: Event): void => {
    const message = (event as MessageEvent<ClipEmbedderWorkerResponse>).data;
    if (message.type === 'embedResult') {
      const observer = this.pendingRequests.get(message.id);
      this.pendingRequests.delete(message.id);
      if (observer) {
        observer.next(message.embedding);
        observer.complete();
      }
      if (this.worker && this.pendingRequests.size === 0) {
        this.scheduleIdleDispose();
      }
    } else if (message.type === 'embedError') {
      const observer = this.pendingRequests.get(message.id);
      this.pendingRequests.delete(message.id);
      if (observer) {
        observer.error(new Error(message.error));
      }
      if (this.worker && this.pendingRequests.size === 0) {
        this.scheduleIdleDispose();
      }
    }
  };

  private readonly handleWorkerError = (event: Event): void => {
    const errorEvent = event as ErrorEvent;
    const message = errorEvent.message || 'CLIP embedder worker error';
    this.terminateWorker(new Error(message));
  };

  private readonly handleDisposingWorkerMessage = (event: Event): void => {
    const message = (event as MessageEvent<ClipEmbedderWorkerResponse>).data;
    if (message.type === 'disposed') {
      this.forceTerminateDisposingWorker();
    }
  };

  private readonly handleDisposingWorkerError = (): void => {
    this.forceTerminateDisposingWorker();
  };

  constructor() {
    this.window.addEventListener('pagehide', this.handlePageHide);
  }

  isEnabled(): boolean {
    const isMobile =
      /Android|iPhone|iPad|iPod|Opera Mini|IEMobile|WPDesktop/i.test(
        this.navigator.userAgent,
      );

    return !isMobile;
  }

  /** Gets the text embeddings for a particular query */
  getTextEmbedding(text: string): Observable<Float32Array | null> {
    if (!this.isEnabled()) {
      console.warn('Skipping model load due to low RAM or mobile device.');
      return of(null);
    }

    return new Observable<Float32Array | null>((observer) => {
      this.clearIdleTimer();
      this.forceTerminateDisposingWorker();

      const worker = this.ensureWorker();
      const id = ++this.nextRequestId;
      this.pendingRequests.set(id, observer);
      worker.postMessage({ type: 'embed', id, text });

      return () => {
        if (
          this.pendingRequests.delete(id) &&
          this.pendingRequests.size === 0
        ) {
          this.scheduleIdleDispose();
        }
      };
    });
  }

  /** Gracefully releases ONNX sessions & WebGPU device in the worker, then terminates it. */
  dispose(): void {
    this.clearIdleTimer();
    if (!this.worker) {
      return;
    }

    const workerToDispose = this.worker;
    this.worker = null;
    workerToDispose.removeEventListener('message', this.handleWorkerMessage);
    workerToDispose.removeEventListener('error', this.handleWorkerError);

    this.rejectPendingRequests(new Error('CLIP embedder disposed'));

    this.disposingWorker = workerToDispose;
    workerToDispose.addEventListener(
      'message',
      this.handleDisposingWorkerMessage,
    );
    workerToDispose.addEventListener('error', this.handleDisposingWorkerError);
    this.disposeTimeoutId = setTimeout(() => {
      this.forceTerminateDisposingWorker();
    }, this.gracefulDisposeTimeoutMs);

    workerToDispose.postMessage({ type: 'dispose' });
  }

  /** Immediately terminates the worker to reclaim WASM and WebGPU memory synchronously. */
  terminateWorker(error?: Error): void {
    this.clearIdleTimer();
    this.forceTerminateDisposingWorker();

    if (this.worker) {
      const activeWorker = this.worker;
      this.worker = null;
      activeWorker.removeEventListener('message', this.handleWorkerMessage);
      activeWorker.removeEventListener('error', this.handleWorkerError);
      activeWorker.terminate();
    }

    this.rejectPendingRequests(
      error ?? new Error('CLIP embedder worker terminated'),
    );
  }

  ngOnDestroy(): void {
    this.window.removeEventListener('pagehide', this.handlePageHide);
    this.terminateWorker();
  }

  private ensureWorker(): ClipEmbedderWorkerLike {
    if (!this.worker) {
      const worker = this.createWorker();
      worker.addEventListener('message', this.handleWorkerMessage);
      worker.addEventListener('error', this.handleWorkerError);
      this.worker = worker;
    }
    return this.worker;
  }

  private scheduleIdleDispose(): void {
    this.clearIdleTimer();
    this.idleTimerId = setTimeout(() => {
      this.idleTimerId = null;
      this.dispose();
    }, this.idleDisposeMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimerId !== null) {
      clearTimeout(this.idleTimerId);
      this.idleTimerId = null;
    }
  }

  private forceTerminateDisposingWorker(): void {
    if (this.disposeTimeoutId !== null) {
      clearTimeout(this.disposeTimeoutId);
      this.disposeTimeoutId = null;
    }
    if (this.disposingWorker) {
      const worker = this.disposingWorker;
      this.disposingWorker = null;
      worker.removeEventListener('message', this.handleDisposingWorkerMessage);
      worker.removeEventListener('error', this.handleDisposingWorkerError);
      worker.terminate();
    }
  }

  private rejectPendingRequests(error: Error): void {
    const pending = Array.from(this.pendingRequests.values());
    this.pendingRequests.clear();
    for (const observer of pending) {
      observer.error(error);
    }
  }
}
