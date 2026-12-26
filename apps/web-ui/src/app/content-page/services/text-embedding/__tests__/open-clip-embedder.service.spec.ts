import { fakeAsync, TestBed, tick } from '@angular/core/testing';

import { NAVIGATOR, WINDOW } from '../../../../app.tokens';
import {
  CLIP_EMBEDDER_CONFIG,
  ClipEmbedderUnavailableError,
  DEFAULT_CLIP_EMBEDDER_CONFIG,
  OpenClipEmbedderService,
} from '../open-clip-embedder.service';
import { MockWorkerPort } from './mock-worker-port';

describe('OpenClipEmbedderService', () => {
  let createdWorkers: MockWorkerPort[];
  let createWorkerSpy: jasmine.Spy;
  let mockWindowTarget: EventTarget;

  beforeEach(() => {
    createdWorkers = [];
    createWorkerSpy = jasmine.createSpy('createWorker').and.callFake(() => {
      const worker = new MockWorkerPort();
      createdWorkers.push(worker);
      return worker;
    });
    mockWindowTarget = new EventTarget();
  });

  function createService(
    userAgent = 'Mozilla/5.0',
    idleDisposeMs = 5000,
    gracefulDisposeTimeoutMs = 1000,
    maxConsecutiveCrashes = 2,
  ): OpenClipEmbedderService {
    TestBed.configureTestingModule({
      providers: [
        OpenClipEmbedderService,
        { provide: NAVIGATOR, useValue: { userAgent } },
        { provide: WINDOW, useValue: mockWindowTarget },
        {
          provide: CLIP_EMBEDDER_CONFIG,
          useValue: {
            createWorker: createWorkerSpy,
            idleDisposeMs,
            gracefulDisposeTimeoutMs,
            maxConsecutiveCrashes,
          },
        },
      ],
    });
    return TestBed.inject(OpenClipEmbedderService);
  }

  it('should provide default config and create a module Worker', () => {
    const fakeWorker = new MockWorkerPort();
    const workerCtorSpy = spyOn(window, 'Worker').and.returnValue(
      fakeWorker as unknown as Worker,
    );

    TestBed.configureTestingModule({});
    const config = TestBed.inject(CLIP_EMBEDDER_CONFIG);

    expect(config).toBe(DEFAULT_CLIP_EMBEDDER_CONFIG);
    expect(config.createWorker()).toBe(fakeWorker);
    expect(workerCtorSpy).toHaveBeenCalledWith(jasmine.any(URL), {
      type: 'module',
    });
  });

  it('should not spawn a worker until getTextEmbedding is subscribed', () => {
    const service = createService();

    const embedding$ = service.getTextEmbedding('not subscribed yet');
    expect(embedding$).toBeTruthy();
    expect(createWorkerSpy).not.toHaveBeenCalled();
  });

  it('should return normalized embeddings and reuse the worker across queries', () => {
    const service = createService();
    const results: (Float32Array | null)[] = [];

    service.getTextEmbedding('first query').subscribe((v) => results.push(v));
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1, 0.2, 0.3]),
    });

    service.getTextEmbedding('second query').subscribe((v) => results.push(v));
    worker.emitMessage({
      type: 'embedResult',
      id: 2,
      embedding: new Float32Array([0.4, 0.5, 0.6]),
    });

    expect(createWorkerSpy).toHaveBeenCalledTimes(1);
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
      expect(createWorkerSpy).not.toHaveBeenCalled();
      done();
    });
  });

  it('should terminate worker immediately on pagehide and respawn on subsequent queries', () => {
    const service = createService();
    const errors: Error[] = [];

    service.getTextEmbedding('in-flight').subscribe({
      error: (err: Error) => errors.push(err),
    });
    const firstWorker = createdWorkers[0];

    mockWindowTarget.dispatchEvent(new Event('pagehide'));

    expect(firstWorker.terminate).toHaveBeenCalledTimes(1);
    expect(errors[0].message).toBe('CLIP embedder worker terminated');

    const sub = service.getTextEmbedding('after pagehide').subscribe({
      error: () => undefined,
    });
    expect(createWorkerSpy).toHaveBeenCalledTimes(2);
    sub.unsubscribe();
  });

  it('should remove pagehide listener and terminate worker on ngOnDestroy', () => {
    const service = createService();
    service.getTextEmbedding('test').subscribe({ error: () => undefined });
    const worker = createdWorkers[0];

    service.ngOnDestroy();
    expect(worker.terminate).toHaveBeenCalledTimes(1);

    mockWindowTarget.dispatchEvent(new Event('pagehide'));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('should gracefully dispose and terminate after idle timeout', fakeAsync(() => {
    const service = createService('Mozilla/5.0', 5000, 1000);

    service.getTextEmbedding('sunset').subscribe();
    const worker = createdWorkers[0];
    worker.emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1]),
    });

    tick(4999);
    expect(worker.postedMessages.length).toBe(1);

    tick(1);
    expect(worker.postedMessages[1]).toEqual({ type: 'dispose' });

    worker.emitMessage({ type: 'disposed' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  }));

  it('should safely handle dispose() when inactive and force-terminate a disposing worker on a new query', () => {
    const service = createService();
    service.dispose();

    service.getTextEmbedding('first').subscribe({ error: () => undefined });
    const firstWorker = createdWorkers[0];
    service.dispose();
    expect(firstWorker.terminate).not.toHaveBeenCalled();

    const sub = service
      .getTextEmbedding('second')
      .subscribe({ error: () => undefined });
    expect(firstWorker.terminate).toHaveBeenCalledTimes(1);
    expect(createWorkerSpy).toHaveBeenCalledTimes(2);
    sub.unsubscribe();
  });

  it('should clear active client reference and trip circuit breaker after repeated worker crashes', () => {
    const service = createService('Mozilla/5.0', 5000, 1000, 2);
    const errors: Error[] = [];

    // First crash -> allowed to respawn
    service.getTextEmbedding('crash 1').subscribe({
      error: (err: Error) => errors.push(err),
    });
    createdWorkers[0].emitError('WebGPU OOM');
    expect(createdWorkers[0].terminate).toHaveBeenCalledTimes(1);
    expect(errors[0].message).toBe('WebGPU OOM');

    // Second consecutive crash -> trips circuit breaker
    service.getTextEmbedding('crash 2').subscribe({
      error: (err: Error) => errors.push(err),
    });
    createdWorkers[1].emitError('WebGPU OOM again');
    expect(createdWorkers[1].terminate).toHaveBeenCalledTimes(1);
    expect(errors[1].message).toBe('WebGPU OOM again');

    // Subsequent call fails fast without spawning another worker
    service.getTextEmbedding('blocked by circuit breaker').subscribe({
      error: (err: Error) => errors.push(err),
    });
    expect(createWorkerSpy).toHaveBeenCalledTimes(2);
    expect(errors[2]).toBeInstanceOf(ClipEmbedderUnavailableError);
    expect(errors[2].name).toBe('ClipEmbedderUnavailableError');
  });

  it('should reset the crash counter after a successful embedding', () => {
    const service = createService('Mozilla/5.0', 5000, 1000, 2);

    // 1st crash
    service.getTextEmbedding('crash 1').subscribe({ error: () => undefined });
    createdWorkers[0].emitError('transient crash');

    // Recovery succeeds -> resets crash counter to 0
    service.getTextEmbedding('recovery').subscribe();
    createdWorkers[1].emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1, 0.2]),
    });

    // Another single crash should still allow a respawn
    service.getTextEmbedding('crash 2').subscribe({ error: () => undefined });
    createdWorkers[1].emitError('isolated crash');

    const sub = service
      .getTextEmbedding('still allowed')
      .subscribe({ error: () => undefined });
    expect(createWorkerSpy).toHaveBeenCalledTimes(3);
    sub.unsubscribe();
  });
});
