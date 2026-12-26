import { TestBed } from '@angular/core/testing';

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

  it('should preload once in a worker when eligible and skip on mobile or when circuit is open', () => {
    const service = createService('Mozilla/5.0', 1000, 1);

    service.preload();
    service.preload();
    expect(createWorkerSpy).toHaveBeenCalledTimes(1);
    expect(createdWorkers[0].postedMessages).toEqual([{ type: 'preload' }]);

    // Crash trips circuit breaker -> subsequent preload is a no-op
    createdWorkers[0].emitError('OOM during preload');
    service.preload();
    expect(createWorkerSpy).toHaveBeenCalledTimes(1);

    // Mobile device skips preload
    TestBed.resetTestingModule();
    createWorkerSpy.calls.reset();
    const mobileService = createService('Android');
    mobileService.preload();
    expect(createWorkerSpy).not.toHaveBeenCalled();
  });

  it('should reuse the preloaded worker when getTextEmbedding is called', () => {
    const service = createService();
    const results: (Float32Array | null)[] = [];

    service.preload();
    service.getTextEmbedding('first query').subscribe((v) => results.push(v));
    const worker = createdWorkers[0];
    expect(worker.postedMessages).toEqual([
      { type: 'preload' },
      { type: 'embed', id: 1, text: 'first query' },
    ]);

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

  it('should terminate worker immediately on pagehide even while preloading or embedding', () => {
    const service = createService();
    const errors: Error[] = [];

    service.preload();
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
    service.preload();
    const worker = createdWorkers[0];

    service.ngOnDestroy();
    expect(worker.terminate).toHaveBeenCalledTimes(1);

    mockWindowTarget.dispatchEvent(new Event('pagehide'));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('should safely handle dispose() and clean up disposing client on confirmation or new query', () => {
    const service = createService();
    service.dispose();

    // Case 1: graceful dispose confirmed by worker
    service.preload();
    const firstWorker = createdWorkers[0];
    service.dispose();
    expect(firstWorker.postedMessages[1]).toEqual({ type: 'dispose' });
    firstWorker.emitMessage({ type: 'disposed' });
    expect(firstWorker.terminate).toHaveBeenCalledTimes(1);

    // Case 2: new query arrives while previous worker is still disposing
    service.getTextEmbedding('first').subscribe({ error: () => undefined });
    const secondWorker = createdWorkers[1];
    service.dispose();
    expect(secondWorker.terminate).not.toHaveBeenCalled();

    const sub = service
      .getTextEmbedding('second')
      .subscribe({ error: () => undefined });
    expect(secondWorker.terminate).toHaveBeenCalledTimes(1);
    expect(createWorkerSpy).toHaveBeenCalledTimes(3);
    sub.unsubscribe();
  });

  it('should trip circuit breaker after repeated worker crashes', () => {
    const service = createService('Mozilla/5.0', 1000, 2);
    const errors: Error[] = [];

    service.getTextEmbedding('crash 1').subscribe({
      error: (err: Error) => errors.push(err),
    });
    createdWorkers[0].emitError('WebGPU OOM');
    expect(createdWorkers[0].terminate).toHaveBeenCalledTimes(1);
    expect(errors[0].message).toBe('WebGPU OOM');

    service.getTextEmbedding('crash 2').subscribe({
      error: (err: Error) => errors.push(err),
    });
    createdWorkers[1].emitError('WebGPU OOM again');
    expect(createdWorkers[1].terminate).toHaveBeenCalledTimes(1);
    expect(errors[1].message).toBe('WebGPU OOM again');

    service.getTextEmbedding('blocked by circuit breaker').subscribe({
      error: (err: Error) => errors.push(err),
    });
    expect(createWorkerSpy).toHaveBeenCalledTimes(2);
    expect(errors[2]).toBeInstanceOf(ClipEmbedderUnavailableError);
    expect(errors[2].name).toBe('ClipEmbedderUnavailableError');
  });

  it('should reset the crash counter after a successful embedding', () => {
    const service = createService('Mozilla/5.0', 1000, 2);

    service.getTextEmbedding('crash 1').subscribe({ error: () => undefined });
    createdWorkers[0].emitError('transient crash');

    service.getTextEmbedding('recovery').subscribe();
    createdWorkers[1].emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1, 0.2]),
    });

    service.getTextEmbedding('crash 2').subscribe({ error: () => undefined });
    createdWorkers[1].emitError('isolated crash');

    const sub = service
      .getTextEmbedding('still allowed')
      .subscribe({ error: () => undefined });
    expect(createWorkerSpy).toHaveBeenCalledTimes(3);
    sub.unsubscribe();
  });
});
