import { fakeAsync, TestBed, tick } from '@angular/core/testing';

import { NAVIGATOR, WINDOW } from '../../../../app.tokens';
import {
  CLIP_EMBEDDER_GRACEFUL_DISPOSE_TIMEOUT_MS,
  CLIP_EMBEDDER_IDLE_DISPOSE_MS,
  CLIP_EMBEDDER_WORKER_FACTORY,
  ClipEmbedderWorkerLike,
  DEFAULT_GRACEFUL_DISPOSE_TIMEOUT_MS,
  DEFAULT_IDLE_DISPOSE_MS,
  OpenClipEmbedderService,
} from '../open-clip-embedder.service';
import {
  ClipEmbedderWorkerRequest,
  ClipEmbedderWorkerResponse,
} from '../open-clip-embedder.worker-protocol';

class MockClipWorker implements ClipEmbedderWorkerLike {
  readonly postedMessages: ClipEmbedderWorkerRequest[] = [];
  readonly terminate = jasmine.createSpy('terminate');
  private readonly listeners = new Map<'message' | 'error', Set<EventListener>>(
    [
      ['message', new Set()],
      ['error', new Set()],
    ],
  );

  postMessage(message: ClipEmbedderWorkerRequest): void {
    this.postedMessages.push(message);
  }

  addEventListener(type: 'message' | 'error', listener: EventListener): void {
    this.listeners.get(type)?.add(listener);
  }

  removeEventListener(
    type: 'message' | 'error',
    listener: EventListener,
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  emitMessage(data: ClipEmbedderWorkerResponse): void {
    const event = new MessageEvent('message', { data });
    for (const listener of Array.from(this.listeners.get('message') ?? [])) {
      listener(event);
    }
  }

  emitError(message = ''): void {
    const event = new ErrorEvent('error', { message });
    for (const listener of Array.from(this.listeners.get('error') ?? [])) {
      listener(event);
    }
  }
}

describe('OpenClipEmbedderService', () => {
  let createdWorkers: MockClipWorker[];
  let workerFactorySpy: jasmine.Spy;
  let mockWindowTarget: EventTarget;

  beforeEach(() => {
    createdWorkers = [];
    workerFactorySpy = jasmine.createSpy('workerFactory').and.callFake(() => {
      const worker = new MockClipWorker();
      createdWorkers.push(worker);
      return worker;
    });
    mockWindowTarget = new EventTarget();
  });

  function createService(
    userAgent = 'Mozilla/5.0',
    idleDisposeMs = 5000,
    gracefulDisposeTimeoutMs = 1000,
  ): OpenClipEmbedderService {
    TestBed.configureTestingModule({
      providers: [
        OpenClipEmbedderService,
        {
          provide: NAVIGATOR,
          useValue: { userAgent },
        },
        {
          provide: WINDOW,
          useValue: mockWindowTarget,
        },
        {
          provide: CLIP_EMBEDDER_WORKER_FACTORY,
          useValue: workerFactorySpy,
        },
        {
          provide: CLIP_EMBEDDER_IDLE_DISPOSE_MS,
          useValue: idleDisposeMs,
        },
        {
          provide: CLIP_EMBEDDER_GRACEFUL_DISPOSE_TIMEOUT_MS,
          useValue: gracefulDisposeTimeoutMs,
        },
      ],
    });
    return TestBed.inject(OpenClipEmbedderService);
  }

  it('should provide default injection token values and construct a module Worker', () => {
    const fakeWorker = new MockClipWorker();
    const workerCtorSpy = spyOn(window, 'Worker').and.returnValue(
      fakeWorker as unknown as Worker,
    );

    TestBed.configureTestingModule({});
    const factory = TestBed.inject(CLIP_EMBEDDER_WORKER_FACTORY);
    const idleMs = TestBed.inject(CLIP_EMBEDDER_IDLE_DISPOSE_MS);
    const disposeTimeoutMs = TestBed.inject(
      CLIP_EMBEDDER_GRACEFUL_DISPOSE_TIMEOUT_MS,
    );

    expect(idleMs).toBe(DEFAULT_IDLE_DISPOSE_MS);
    expect(disposeTimeoutMs).toBe(DEFAULT_GRACEFUL_DISPOSE_TIMEOUT_MS);

    const worker = factory();
    expect(worker).toBe(fakeWorker);
    expect(workerCtorSpy).toHaveBeenCalledWith(jasmine.any(URL), {
      type: 'module',
    });
  });

  it('should not spawn a worker until getTextEmbedding is subscribed', () => {
    createService();

    expect(workerFactorySpy).not.toHaveBeenCalled();
  });

  it('should return normalized text embedding and reuse the worker across queries', () => {
    const service = createService();
    const results: (Float32Array | null)[] = [];

    service.getTextEmbedding('first query').subscribe((embedding) => {
      results.push(embedding);
    });

    expect(workerFactorySpy).toHaveBeenCalledTimes(1);
    const worker = createdWorkers[0];
    expect(worker.postedMessages).toEqual([
      { type: 'embed', id: 1, text: 'first query' },
    ]);

    worker.emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1, 0.2, 0.3]),
    });

    service.getTextEmbedding('second query').subscribe((embedding) => {
      results.push(embedding);
    });

    expect(workerFactorySpy).toHaveBeenCalledTimes(1);
    expect(worker.postedMessages[1]).toEqual({
      type: 'embed',
      id: 2,
      text: 'second query',
    });

    worker.emitMessage({
      type: 'embedResult',
      id: 2,
      embedding: new Float32Array([0.4, 0.5, 0.6]),
    });

    expect(results).toEqual([
      new Float32Array([0.1, 0.2, 0.3]),
      new Float32Array([0.4, 0.5, 0.6]),
    ]);
  });

  it('should return null without spawning a worker on mobile browsers', (done) => {
    const service = createService('Android');

    expect(service.isEnabled()).toBeFalse();
    service.getTextEmbedding('test').subscribe((embedding) => {
      expect(embedding).toBeNull();
      expect(workerFactorySpy).not.toHaveBeenCalled();
      done();
    });
  });

  it('should propagate embedError from the worker and ignore unknown request IDs or non-embed messages', fakeAsync(() => {
    const service = createService();
    const receivedErrors: Error[] = [];

    service.getTextEmbedding('fail query').subscribe({
      error: (err: Error) => receivedErrors.push(err),
    });

    const worker = createdWorkers[0];
    // Unknown IDs and unrelated message types are ignored safely
    worker.emitMessage({
      type: 'embedResult',
      id: 999,
      embedding: new Float32Array([1]),
    });
    worker.emitMessage({
      type: 'embedError',
      id: 999,
      error: 'stale error',
    });
    worker.emitMessage({ type: 'disposed' });

    worker.emitMessage({
      type: 'embedError',
      id: 1,
      error: 'model download failed',
    });

    expect(receivedErrors.length).toBe(1);
    expect(receivedErrors[0].message).toBe('model download failed');

    // Idle timer scheduled after error completes
    tick(5000);
    expect(worker.postedMessages[1]).toEqual({ type: 'dispose' });
    worker.emitMessage({ type: 'disposed' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  }));

  it('should terminate worker immediately on pagehide even while model is loading', () => {
    const service = createService();
    const errors: Error[] = [];

    service.getTextEmbedding('in-flight query').subscribe({
      error: (err: Error) => errors.push(err),
    });

    const worker = createdWorkers[0];
    mockWindowTarget.dispatchEvent(new Event('pagehide'));

    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(errors.length).toBe(1);
    expect(errors[0].message).toBe('CLIP embedder worker terminated');

    // Subsequent queries spawn a fresh worker
    const sub = service.getTextEmbedding('after reload').subscribe({
      error: () => undefined,
    });
    expect(workerFactorySpy).toHaveBeenCalledTimes(2);
    sub.unsubscribe();
  });

  it('should remove pagehide listener and terminate worker on ngOnDestroy', () => {
    const service = createService();
    service.getTextEmbedding('test').subscribe({
      error: () => undefined,
    });
    const worker = createdWorkers[0];

    service.ngOnDestroy();
    expect(worker.terminate).toHaveBeenCalledTimes(1);

    // Further pagehide events should do nothing
    mockWindowTarget.dispatchEvent(new Event('pagehide'));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('should gracefully dispose and terminate the worker after idle timeout', fakeAsync(() => {
    const service = createService('Mozilla/5.0', 5000, 1000);

    service.getTextEmbedding('sunset').subscribe();
    const worker = createdWorkers[0];

    worker.emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1]),
    });

    // Not disposed before idle timeout
    tick(4999);
    expect(worker.postedMessages.length).toBe(1);
    expect(worker.terminate).not.toHaveBeenCalled();

    // Idle timeout triggers graceful dispose
    tick(1);
    expect(worker.postedMessages[1]).toEqual({ type: 'dispose' });
    expect(worker.terminate).not.toHaveBeenCalled();

    // Stale message while disposing is ignored until disposed arrives
    worker.emitMessage({
      type: 'embedResult',
      id: 2,
      embedding: new Float32Array([0.2]),
    });
    expect(worker.terminate).not.toHaveBeenCalled();

    worker.emitMessage({ type: 'disposed' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  }));

  it('should force-terminate disposing worker if graceful dispose times out or errors', fakeAsync(() => {
    const service = createService('Mozilla/5.0', 5000, 1000);

    // Calling dispose when no worker exists is a safe no-op
    service.dispose();

    // Case 1: graceful dispose times out
    service.getTextEmbedding('timeout test').subscribe({
      error: () => undefined,
    });
    const worker1 = createdWorkers[0];
    service.dispose();
    expect(worker1.postedMessages[1]).toEqual({ type: 'dispose' });
    expect(worker1.terminate).not.toHaveBeenCalled();

    tick(1000);
    expect(worker1.terminate).toHaveBeenCalledTimes(1);

    // Case 2: disposing worker emits error event
    service.getTextEmbedding('error test').subscribe({
      error: () => undefined,
    });
    const worker2 = createdWorkers[1];
    service.dispose();
    worker2.emitError('dispose crash');
    expect(worker2.terminate).toHaveBeenCalledTimes(1);

    // Case 3: new request arrives while previous worker is still disposing
    service.getTextEmbedding('overlap test 1').subscribe({
      error: () => undefined,
    });
    const worker3 = createdWorkers[2];
    service.dispose();
    expect(worker3.terminate).not.toHaveBeenCalled();

    const sub = service.getTextEmbedding('overlap test 2').subscribe({
      error: () => undefined,
    });
    expect(worker3.terminate).toHaveBeenCalledTimes(1);
    expect(createdWorkers.length).toBe(4);
    sub.unsubscribe();
  }));

  it('should handle worker error events by terminating the worker and failing pending requests', () => {
    const service = createService();
    const errors: Error[] = [];

    service.getTextEmbedding('crash with message').subscribe({
      error: (err: Error) => errors.push(err),
    });
    createdWorkers[0].emitError('WebGPU OOM');

    expect(createdWorkers[0].terminate).toHaveBeenCalledTimes(1);
    expect(errors[0].message).toBe('WebGPU OOM');

    // Fallback message when ErrorEvent has empty message
    service.getTextEmbedding('crash without message').subscribe({
      error: (err: Error) => errors.push(err),
    });
    createdWorkers[1].emitError('');

    expect(createdWorkers[1].terminate).toHaveBeenCalledTimes(1);
    expect(errors[1].message).toBe('CLIP embedder worker error');
  });

  it('should schedule idle dispose when the last subscriber unsubscribes early', fakeAsync(() => {
    const service = createService('Mozilla/5.0', 5000, 1000);

    const sub1 = service.getTextEmbedding('req 1').subscribe();
    const sub2 = service.getTextEmbedding('req 2').subscribe();
    const worker = createdWorkers[0];

    // Unsubscribing one of two pending requests does not schedule idle dispose yet
    sub1.unsubscribe();
    tick(5000);
    expect(worker.postedMessages.length).toBe(2);

    // Unsubscribing the final pending request schedules idle dispose
    sub2.unsubscribe();
    tick(5000);
    expect(worker.postedMessages[2]).toEqual({ type: 'dispose' });
    worker.emitMessage({ type: 'disposed' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  }));

  it('should not schedule idle dispose if observer disposes the service synchronously', fakeAsync(() => {
    const service = createService('Mozilla/5.0', 5000, 1000);

    service.getTextEmbedding('sync dispose').subscribe({
      next: () => service.terminateWorker(),
    });
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([1]),
    });

    expect(worker.terminate).toHaveBeenCalledTimes(1);

    // Same for embedError
    service.getTextEmbedding('sync error dispose').subscribe({
      error: () => service.terminateWorker(),
    });
    const worker2 = createdWorkers[1];
    worker2.emitMessage({
      type: 'embedError',
      id: 2,
      error: 'boom',
    });

    expect(worker2.terminate).toHaveBeenCalledTimes(1);
    tick(5000);
  }));
});
