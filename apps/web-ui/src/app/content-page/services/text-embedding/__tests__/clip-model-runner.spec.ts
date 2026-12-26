import * as hf from '@huggingface/transformers';

import { ClipModelRunner, dispatchEmbedderRequest } from '../clip-model-runner';
import {
  EmbedderWorkerResponse,
  MODEL_NAME,
} from '../open-clip-embedder.protocol';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('ClipModelRunner', () => {
  let originalFetch: typeof hf.env.fetch;
  let originalWebGpu: typeof hf.env.backends.onnx.webgpu;
  let tokenizerSpy: jasmine.Spy;
  let textModelSpy: jasmine.Spy & { dispose: jasmine.Spy };
  let loadTokenizerSpy: jasmine.Spy;
  let loadTextModelSpy: jasmine.Spy;
  let inputDisposeSpy: jasmine.Spy;
  let outputDisposeSpy: jasmine.Spy;
  let normalizedDisposeSpy: jasmine.Spy;
  let gpuDeviceDestroySpy: jasmine.Spy;
  let baseFetchSpy: jasmine.Spy<typeof fetch>;

  beforeEach(() => {
    originalFetch = hf.env.fetch;
    originalWebGpu = hf.env.backends.onnx.webgpu;

    inputDisposeSpy = jasmine.createSpy('input.dispose');
    outputDisposeSpy = jasmine.createSpy('output.dispose');
    normalizedDisposeSpy = jasmine.createSpy('normalized.dispose');
    gpuDeviceDestroySpy = jasmine.createSpy('gpuDevice.destroy');
    baseFetchSpy = jasmine
      .createSpy<typeof fetch>('baseFetch')
      .and.resolveTo(new Response());

    (hf.env.backends.onnx as { webgpu?: unknown }).webgpu = {
      device: { destroy: gpuDeviceDestroySpy },
    };

    tokenizerSpy = jasmine.createSpy('tokenizer').and.returnValue({
      input_ids: { dispose: inputDisposeSpy },
      plainNumber: 42,
      emptyField: null,
    });

    const modelCall = jasmine.createSpy('textModel').and.resolveTo({
      text_embeds: {
        dispose: outputDisposeSpy,
        normalize: () => ({
          data: new Float32Array([0.1, 0.2, 0.3]),
          dispose: normalizedDisposeSpy,
        }),
      },
    });
    textModelSpy = Object.assign(modelCall, {
      dispose: jasmine.createSpy('textModel.dispose').and.resolveTo([]),
    });

    loadTokenizerSpy = spyOn(hf.AutoTokenizer, 'from_pretrained').and.resolveTo(
      tokenizerSpy as unknown as hf.PreTrainedTokenizer,
    );
    loadTextModelSpy = spyOn(
      hf.CLIPTextModelWithProjection,
      'from_pretrained',
    ).and.resolveTo(textModelSpy as unknown as hf.PreTrainedModel);
  });

  afterEach(() => {
    hf.env.fetch = originalFetch;
    (hf.env.backends.onnx as { webgpu?: unknown }).webgpu = originalWebGpu;
  });

  it('should load models lazily once, compute normalized embeddings, and dispose intermediate tensors', async () => {
    const runner = new ClipModelRunner(() => true, baseFetchSpy);

    expect(loadTokenizerSpy).not.toHaveBeenCalled();
    expect(loadTextModelSpy).not.toHaveBeenCalled();

    const first = await runner.embed('sunset beach');
    expect(first).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(loadTokenizerSpy).toHaveBeenCalledOnceWith(MODEL_NAME);
    expect(loadTextModelSpy).toHaveBeenCalledOnceWith(MODEL_NAME, {
      device: 'webgpu',
      dtype: 'fp32',
    });
    expect(tokenizerSpy).toHaveBeenCalledWith('sunset beach', {
      padding: true,
      truncation: true,
    });
    expect(inputDisposeSpy).toHaveBeenCalledTimes(1);
    expect(outputDisposeSpy).toHaveBeenCalledTimes(1);
    expect(normalizedDisposeSpy).toHaveBeenCalledTimes(1);

    const second = await runner.embed('mountain');
    expect(second).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(loadTokenizerSpy).toHaveBeenCalledTimes(1);
    expect(loadTextModelSpy).toHaveBeenCalledTimes(1);
  });

  it('should preload models once and skip preload when already disposed', async () => {
    const runner = new ClipModelRunner(() => true, baseFetchSpy);

    await runner.preload();
    expect(loadTokenizerSpy).toHaveBeenCalledTimes(1);
    expect(loadTextModelSpy).toHaveBeenCalledTimes(1);

    const embedding = await runner.embed('reuses preloaded model');
    expect(embedding).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(loadTextModelSpy).toHaveBeenCalledTimes(1);

    await runner.dispose();
    await runner.preload();
    expect(loadTextModelSpy).toHaveBeenCalledTimes(1);
  });

  it('should use default constructor navigator and fetch when arguments are omitted', async () => {
    const runner = new ClipModelRunner();
    const embedding = await runner.embed('defaults');

    expect(embedding).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(loadTextModelSpy).toHaveBeenCalledWith(MODEL_NAME, {
      device: 'gpu' in navigator ? 'webgpu' : 'wasm',
      dtype: 'fp32',
    });
  });

  it('should handle tokenizer returning undefined and tensors without dispose()', async () => {
    tokenizerSpy.and.returnValue(undefined);
    textModelSpy.and.resolveTo({
      text_embeds: {
        normalize: () => ({
          data: new Float32Array([0.4, 0.5]),
        }),
      },
    });

    const runner = new ClipModelRunner(() => false, baseFetchSpy);
    const embedding = await runner.embed('plain');

    expect(embedding).toEqual(new Float32Array([0.4, 0.5]));
  });

  it('should use wasm when WebGPU is unavailable and skip GPU teardown on dispose', async () => {
    const runner = new ClipModelRunner(() => false, baseFetchSpy);

    await runner.embed('wasm query');
    expect(loadTextModelSpy).toHaveBeenCalledWith(MODEL_NAME, {
      device: 'wasm',
      dtype: 'fp32',
    });

    await runner.dispose();
    expect(runner.disposed).toBeTrue();
    expect(textModelSpy.dispose).toHaveBeenCalledTimes(1);
    expect(gpuDeviceDestroySpy).not.toHaveBeenCalled();
  });

  it('should release ONNX model and destroy WebGPU device on dispose', async () => {
    const runner = new ClipModelRunner(() => true, baseFetchSpy);
    await runner.embed('webgpu query');

    await runner.dispose();

    expect(textModelSpy.dispose).toHaveBeenCalledTimes(1);
    expect(gpuDeviceDestroySpy).toHaveBeenCalledTimes(1);
    expect('device' in (hf.env.backends.onnx.webgpu as object)).toBeFalse();
  });

  it('should abort in-flight fetches and dispose models resolved after dispose()', async () => {
    const deferredModel = createDeferred<hf.PreTrainedModel>();
    loadTextModelSpy.and.returnValue(deferredModel.promise);

    const runner = new ClipModelRunner(() => true, baseFetchSpy);
    const embedPromise = runner.embed('in-flight');

    await hf.env.fetch('https://huggingface.co/model.onnx', { method: 'GET' });
    const fetchInit = baseFetchSpy.calls.mostRecent().args[1] as RequestInit;
    const signal = fetchInit.signal as AbortSignal;
    expect(signal.aborted).toBeFalse();

    const disposePromise = runner.dispose();
    expect(signal.aborted).toBeTrue();

    deferredModel.resolve(textModelSpy as unknown as hf.PreTrainedModel);
    await expectAsync(embedPromise).toBeRejectedWithError(
      'CLIP embedder was disposed during model load',
    );
    await disposePromise;

    expect(textModelSpy.dispose).toHaveBeenCalledTimes(1);
    expect(gpuDeviceDestroySpy).toHaveBeenCalledTimes(1);
  });

  it('should handle dispose gracefully when an in-flight load rejects', async () => {
    const deferredModel = createDeferred<hf.PreTrainedModel>();
    loadTextModelSpy.and.returnValue(deferredModel.promise);

    const runner = new ClipModelRunner(() => true, baseFetchSpy);
    const embedPromise = runner.embed('aborted');
    const disposePromise = runner.dispose();

    deferredModel.reject(new DOMException('Aborted', 'AbortError'));
    await expectAsync(embedPromise).toBeRejected();
    await disposePromise;

    expect(textModelSpy.dispose).not.toHaveBeenCalled();
    expect(gpuDeviceDestroySpy).toHaveBeenCalledTimes(1);
  });

  it('should allow retry after a transient model load failure', async () => {
    loadTextModelSpy.and.returnValues(
      Promise.reject(new Error('network timeout')),
      Promise.resolve(textModelSpy as unknown as hf.PreTrainedModel),
    );

    const runner = new ClipModelRunner(() => false, baseFetchSpy);

    await expectAsync(runner.embed('first')).toBeRejectedWithError(
      'network timeout',
    );
    const second = await runner.embed('second');
    expect(second).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(loadTextModelSpy).toHaveBeenCalledTimes(2);
  });

  it('should reject embed calls after dispose and tolerate missing or throwing teardown targets', async () => {
    // Disposing before any model load
    const unusedRunner = new ClipModelRunner(() => true, baseFetchSpy);
    await unusedRunner.dispose();
    await expectAsync(unusedRunner.embed('after')).toBeRejectedWithError(
      'CLIP embedder has been disposed',
    );

    // Missing webgpu env object
    (hf.env.backends.onnx as { webgpu?: unknown }).webgpu = undefined;
    const noWebGpuEnvRunner = new ClipModelRunner(() => true, baseFetchSpy);
    await noWebGpuEnvRunner.embed('no env');
    await noWebGpuEnvRunner.dispose();

    // Non-destroyable webgpu device
    (hf.env.backends.onnx as { webgpu?: unknown }).webgpu = { device: null };
    const nullDeviceRunner = new ClipModelRunner(() => true, baseFetchSpy);
    await nullDeviceRunner.embed('null device');
    await nullDeviceRunner.dispose();

    // Throwing model.dispose() and throwing webgpu.device getter
    textModelSpy.dispose.and.rejectWith(new Error('session release error'));
    (hf.env.backends.onnx as { webgpu?: unknown }).webgpu = {
      get device() {
        return Promise.reject(new Error('gpu lost'));
      },
    };
    const failingCleanupRunner = new ClipModelRunner(() => true, baseFetchSpy);
    await failingCleanupRunner.embed('failing cleanup');
    await expectAsync(failingCleanupRunner.dispose()).toBeResolved();
  });
});

describe('dispatchEmbedderRequest', () => {
  let posted: {
    message: EmbedderWorkerResponse;
    transfer?: Transferable[];
  }[];
  let postMessage: (
    message: EmbedderWorkerResponse,
    transfer?: Transferable[],
  ) => void;

  beforeEach(() => {
    posted = [];
    postMessage = (message, transfer) => {
      posted.push({ message, transfer });
    };
  });

  it('should dispatch preload requests and handle preload failures quietly', async () => {
    const warnSpy = spyOn(console, 'warn');
    const runner = {
      disposed: false,
      preload: jasmine
        .createSpy('preload')
        .and.returnValues(
          Promise.resolve(),
          Promise.reject(new Error('offline')),
        ),
      embed: jasmine.createSpy('embed'),
      dispose: jasmine.createSpy('dispose'),
    };

    await dispatchEmbedderRequest(runner, { type: 'preload' }, postMessage);
    expect(runner.preload).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();

    await dispatchEmbedderRequest(runner, { type: 'preload' }, postMessage);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // Suppress warning when already disposed
    warnSpy.calls.reset();
    const disposedRunner = {
      disposed: true,
      preload: jasmine
        .createSpy('preload')
        .and.rejectWith(new Error('aborted')),
      embed: jasmine.createSpy('embed'),
      dispose: jasmine.createSpy('dispose'),
    };
    await dispatchEmbedderRequest(
      disposedRunner,
      { type: 'preload' },
      postMessage,
    );
    expect(warnSpy).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it('should dispatch embed requests and transfer the resulting Float32Array buffer', async () => {
    const embedding = new Float32Array([0.1, 0.2]);
    const runner = {
      disposed: false,
      preload: jasmine.createSpy('preload'),
      embed: jasmine.createSpy('embed').and.resolveTo(embedding),
      dispose: jasmine.createSpy('dispose').and.resolveTo(),
    };

    await dispatchEmbedderRequest(
      runner,
      { type: 'embed', id: 7, text: 'beach' },
      postMessage,
    );

    expect(runner.embed).toHaveBeenCalledOnceWith('beach');
    expect(posted).toEqual([
      {
        message: { type: 'embedResult', id: 7, embedding },
        transfer: [embedding.buffer],
      },
    ]);
  });

  it('should dispatch dispose requests and reply with disposed', async () => {
    const runner = {
      disposed: false,
      preload: jasmine.createSpy('preload'),
      embed: jasmine.createSpy('embed'),
      dispose: jasmine.createSpy('dispose').and.resolveTo(),
    };

    await dispatchEmbedderRequest(runner, { type: 'dispose' }, postMessage);

    expect(runner.dispose).toHaveBeenCalledTimes(1);
    expect(posted).toEqual([
      { message: { type: 'disposed' }, transfer: undefined },
    ]);
  });

  it('should post embedError for Error and non-Error rejections when not disposed', async () => {
    const runner = {
      disposed: false,
      preload: jasmine.createSpy('preload'),
      embed: jasmine
        .createSpy('embed')
        .and.returnValues(
          Promise.reject(new Error('download failed')),
          Promise.reject('unexpected failure'),
        ),
      dispose: jasmine.createSpy('dispose'),
    };

    await dispatchEmbedderRequest(
      runner,
      { type: 'embed', id: 1, text: 'a' },
      postMessage,
    );
    await dispatchEmbedderRequest(
      runner,
      { type: 'embed', id: 2, text: 'b' },
      postMessage,
    );

    expect(posted.map((entry) => entry.message)).toEqual([
      { type: 'embedError', id: 1, error: 'download failed' },
      { type: 'embedError', id: 2, error: 'unexpected failure' },
    ]);
  });

  it('should suppress embedResult and embedError when the runner was disposed', async () => {
    const runner = {
      disposed: true,
      preload: jasmine.createSpy('preload'),
      embed: jasmine
        .createSpy('embed')
        .and.returnValues(
          Promise.resolve(new Float32Array([1])),
          Promise.reject(new Error('aborted')),
        ),
      dispose: jasmine.createSpy('dispose'),
    };

    await dispatchEmbedderRequest(
      runner,
      { type: 'embed', id: 1, text: 'a' },
      postMessage,
    );
    await dispatchEmbedderRequest(
      runner,
      { type: 'embed', id: 2, text: 'b' },
      postMessage,
    );

    expect(posted).toEqual([]);
  });
});
