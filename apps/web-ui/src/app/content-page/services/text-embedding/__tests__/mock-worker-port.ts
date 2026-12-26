import { WorkerPort } from '../clip-worker-client';
import {
  EmbedderWorkerRequest,
  EmbedderWorkerResponse,
} from '../open-clip-embedder.protocol';

export class MockWorkerPort implements WorkerPort {
  readonly postedMessages: EmbedderWorkerRequest[] = [];
  readonly terminate = jasmine.createSpy('terminate');

  private readonly messageListeners = new Set<
    (event: MessageEvent<EmbedderWorkerResponse>) => void
  >();
  private readonly errorListeners = new Set<(event: ErrorEvent) => void>();

  postMessage(message: EmbedderWorkerRequest): void {
    this.postedMessages.push(message);
  }

  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<EmbedderWorkerResponse>) => void,
  ): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  addEventListener(
    type: 'message' | 'error',
    listener:
      | ((event: MessageEvent<EmbedderWorkerResponse>) => void)
      | ((event: ErrorEvent) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.add(
        listener as (event: MessageEvent<EmbedderWorkerResponse>) => void,
      );
    } else {
      this.errorListeners.add(listener as (event: ErrorEvent) => void);
    }
  }

  removeEventListener(
    type: 'message',
    listener: (event: MessageEvent<EmbedderWorkerResponse>) => void,
  ): void;
  removeEventListener(
    type: 'error',
    listener: (event: ErrorEvent) => void,
  ): void;
  removeEventListener(
    type: 'message' | 'error',
    listener:
      | ((event: MessageEvent<EmbedderWorkerResponse>) => void)
      | ((event: ErrorEvent) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.delete(
        listener as (event: MessageEvent<EmbedderWorkerResponse>) => void,
      );
    } else {
      this.errorListeners.delete(listener as (event: ErrorEvent) => void);
    }
  }

  emitMessage(data: EmbedderWorkerResponse): void {
    const event = new MessageEvent('message', { data });
    for (const listener of Array.from(this.messageListeners)) {
      listener(event);
    }
  }

  emitError(message: string): void {
    const event = new ErrorEvent('error', { message });
    for (const listener of Array.from(this.errorListeners)) {
      listener(event);
    }
  }
}
