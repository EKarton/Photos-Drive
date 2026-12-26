import { fakeAsync, tick } from '@angular/core/testing';

import { ClipWorkerClient } from '../clip-worker-client';
import { MockWorkerPort } from './mock-worker-port';

describe('ClipWorkerClient', () => {
  let worker: MockWorkerPort;
  let whenTerminatedSpy: jasmine.Spy;
  let client: ClipWorkerClient;

  beforeEach(() => {
    worker = new MockWorkerPort();
    whenTerminatedSpy = jasmine.createSpy('whenTerminated');
    client = new ClipWorkerClient(worker, {
      whenTerminated: whenTerminatedSpy,
    });
  });

  it('should post a preload message to the worker', () => {
    client.preload();

    expect(worker.postedMessages).toEqual([{ type: 'preload' }]);
  });

  it('should correlate concurrent embed requests and emit embeddings', () => {
    const results: Float32Array[] = [];

    client.embed('first').subscribe((v) => results.push(v));
    client.embed('second').subscribe((v) => results.push(v));

    expect(worker.postedMessages).toEqual([
      { type: 'embed', id: 1, text: 'first' },
      { type: 'embed', id: 2, text: 'second' },
    ]);

    worker.emitMessage({
      type: 'embedResult',
      id: 2,
      embedding: new Float32Array([0.2]),
    });
    worker.emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1]),
    });

    expect(results).toEqual([new Float32Array([0.2]), new Float32Array([0.1])]);
  });

  it('should propagate embedError and ignore unknown request IDs or stray disposed messages', () => {
    const errors: Error[] = [];

    client.embed('broken').subscribe({
      error: (err: Error) => errors.push(err),
    });

    worker.emitMessage({ type: 'disposed' });
    worker.emitMessage({
      type: 'embedResult',
      id: 999,
      embedding: new Float32Array([1]),
    });
    worker.emitMessage({
      type: 'embedError',
      id: 1,
      error: 'model load failed',
    });

    expect(errors.length).toBe(1);
    expect(errors[0].message).toBe('model load failed');
  });

  it('should drop pending requests when unsubscribed early', () => {
    const results: Float32Array[] = [];
    const sub = client.embed('cancelled').subscribe((v) => results.push(v));

    sub.unsubscribe();
    worker.emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1]),
    });

    expect(results).toEqual([]);
  });

  it('should gracefully dispose and terminate once the worker confirms disposed', fakeAsync(() => {
    const errors: Error[] = [];
    client.embed('pending').subscribe({
      error: (err: Error) => errors.push(err),
    });

    client.disposeGracefully(1000);
    client.disposeGracefully(1000);

    expect(errors[0].message).toBe('CLIP embedder disposed');
    expect(worker.postedMessages[1]).toEqual({ type: 'dispose' });
    expect(worker.terminate).not.toHaveBeenCalled();

    worker.emitMessage({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([1]),
    });
    expect(worker.terminate).not.toHaveBeenCalled();

    worker.emitMessage({ type: 'disposed' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(whenTerminatedSpy).toHaveBeenCalledOnceWith('requested');

    tick(1000);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  }));

  it('should force-terminate when graceful dispose times out', fakeAsync(() => {
    client.disposeGracefully(500);
    tick(499);
    expect(worker.terminate).not.toHaveBeenCalled();

    tick(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(whenTerminatedSpy).toHaveBeenCalledOnceWith('requested');
  }));

  it('should terminate on worker error events and fail pending requests', () => {
    const errors: Error[] = [];
    client.embed('crash').subscribe({
      error: (err: Error) => errors.push(err),
    });

    worker.emitError('WebGPU OOM');
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(whenTerminatedSpy).toHaveBeenCalledOnceWith('crashed');
    expect(errors[0].message).toBe('WebGPU OOM');

    client.terminate();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('should use a fallback message when a worker ErrorEvent has an empty message', () => {
    const errors: Error[] = [];
    client.embed('empty error').subscribe({
      error: (err: Error) => errors.push(err),
    });

    worker.emitError('');
    expect(errors[0].message).toBe('CLIP embedder worker error');
  });
});
