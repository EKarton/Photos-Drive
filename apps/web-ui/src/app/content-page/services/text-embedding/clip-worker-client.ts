import { Observable, Observer } from 'rxjs';

import {
  EmbedderWorkerRequest,
  EmbedderWorkerResponse,
} from './open-clip-embedder.protocol';

export interface WorkerPort {
  postMessage(message: EmbedderWorkerRequest): void;
  terminate(): void;
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<EmbedderWorkerResponse>) => void,
  ): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  removeEventListener(
    type: 'message',
    listener: (event: MessageEvent<EmbedderWorkerResponse>) => void,
  ): void;
  removeEventListener(
    type: 'error',
    listener: (event: ErrorEvent) => void,
  ): void;
}

export type WorkerTerminationReason = 'requested' | 'crashed';

export interface ClipWorkerClientHooks {
  readonly whenIdle: () => void;
  readonly whenTerminated: (reason: WorkerTerminationReason) => void;
}

type ClientState = 'active' | 'disposing' | 'terminated';

/**
 * Manages the request/response and teardown lifecycle of a single CLIP Web Worker.
 */
export class ClipWorkerClient {
  private readonly pending = new Map<number, Observer<Float32Array>>();
  private nextRequestId = 0;
  private state: ClientState = 'active';
  private disposeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly worker: WorkerPort,
    private readonly hooks: ClipWorkerClientHooks,
  ) {
    this.worker.addEventListener('message', this.handleMessage);
    this.worker.addEventListener('error', this.handleError);
  }

  embed(text: string): Observable<Float32Array> {
    return new Observable<Float32Array>((observer) => {
      const id = ++this.nextRequestId;
      this.pending.set(id, observer);
      this.worker.postMessage({ type: 'embed', id, text });

      return () => {
        if (this.pending.delete(id) && this.pending.size === 0) {
          this.hooks.whenIdle();
        }
      };
    });
  }

  /**
   * Asks the worker to dispose ONNX sessions and WebGPU resources, then terminates it
   * once confirmed or after {@link timeoutMs}.
   */
  disposeGracefully(timeoutMs: number): void {
    if (this.state !== 'active') {
      return;
    }

    this.state = 'disposing';
    this.failPending(new Error('CLIP embedder disposed'));
    this.disposeTimer = setTimeout(() => this.terminate(), timeoutMs);
    this.worker.postMessage({ type: 'dispose' });
  }

  /** Immediately terminates the worker and rejects any pending requests. */
  terminate(error = new Error('CLIP embedder worker terminated')): void {
    this.shutdown(error, 'requested');
  }

  private readonly handleMessage = ({
    data: message,
  }: MessageEvent<EmbedderWorkerResponse>): void => {
    if (message.type === 'disposed') {
      if (this.state === 'disposing') {
        this.terminate();
      }
      return;
    }

    if (this.state !== 'active') {
      return;
    }

    this.settleRequest(message);
  };

  private readonly handleError = ({ message }: ErrorEvent): void => {
    this.shutdown(
      new Error(message || 'CLIP embedder worker error'),
      'crashed',
    );
  };

  private shutdown(error: Error, reason: WorkerTerminationReason): void {
    if (this.state === 'terminated') {
      return;
    }

    this.state = 'terminated';
    if (this.disposeTimer !== null) {
      clearTimeout(this.disposeTimer);
      this.disposeTimer = null;
    }

    this.worker.removeEventListener('message', this.handleMessage);
    this.worker.removeEventListener('error', this.handleError);
    this.worker.terminate();
    this.failPending(error);
    this.hooks.whenTerminated(reason);
  }

  private settleRequest(
    message: Extract<
      EmbedderWorkerResponse,
      { type: 'embedResult' | 'embedError' }
    >,
  ): void {
    const observer = this.pending.get(message.id);
    this.pending.delete(message.id);

    if (observer) {
      if (message.type === 'embedResult') {
        observer.next(message.embedding);
        observer.complete();
      } else {
        observer.error(new Error(message.error));
      }
    }

    if (this.state === 'active' && this.pending.size === 0) {
      this.hooks.whenIdle();
    }
  }

  private failPending(error: Error): void {
    const observers = Array.from(this.pending.values());
    this.pending.clear();
    for (const observer of observers) {
      observer.error(error);
    }
  }
}
