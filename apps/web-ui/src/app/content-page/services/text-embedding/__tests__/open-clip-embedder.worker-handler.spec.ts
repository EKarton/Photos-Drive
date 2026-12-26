import * as hf from '@huggingface/transformers';

import {
  ClipEmbedderWorkerDeps,
  createDefaultWorkerDeps,
  DestroyableGpuDevice,
  OpenClipEmbedderWorkerHandler,
} from '../open-clip-embedder.worker-handler';
import {
  ClipEmbedderWorkerResponse,
  MODEL_NAME,
} from '../open-clip-embedder.worker-protocol';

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

describe('OpenClipEmbedderWorkerHandler', () => {
  let postedMessages: {
    message: ClipEmbedderWorkerResponse;
    transfer?: Transferable[];
  }[];
  let mockTokenizer: jasmine.Spy;
  let mockTextModel: jasmine.Spy & { dispose: jasmine.Spy };
  let mockInputDispose: jasmine.Spy;
  let mockOutputDispose: jasmine.Spy;
  let mockNormalizedDispose: jasmine.Spy;
  let mockGpuDevice: jasmine.SpyObj<DestroyableGpuDevice>;
  let configuredFetch: typeof fetch | null;
  let baseFetchSpy: jasmine.Spy<typeof fetch>;
  let deps: ClipEmbedderWorkerDeps;

  beforeEach(() => {
    postedMessages = [];
    mockInputDispose = jasmine.createSpy('input.dispose');
    mockOutputDispose = jasmine.createSpy('output.dispose');
    mockNormalizedDispose = jasmine.createSpy('normalized.dispose');
    mockGpuDevice = jasmine.createSpyObj<DestroyableGpuDevice>('GPUDevice', [
      'destroy',
    ]);
    configuredFetch = null;
    baseFetchSpy = jasmine
      .createSpy<typeof fetch>('baseFetch')
      .and.resolveTo(new Response());

    mockTokenizer = jasmine.createSpy('tokenizer').and.returnValue({
      input_ids: { dispose: mockInputDispose },
      plainField: 42,
      emptyField: null,
    });

    const textModelCall = jasmine.createSpy('textModel').and.resolveTo({
      text_embeds: {
        dispose: mockOutputDispose,
        normalize: () => ({
          data: new Float32Array([0.1, 0.2, 0.3]),
          dispose: mockNormalizedDispose,
        }),
      },
    });
    mockTextModel = Object.assign(textModelCall, {
      dispose: jasmine.createSpy('textModel.dispose').and.resolveTo([]),
    });

    deps = {
      loadTokenizer: jasmine
        .createSpy('loadTokenizer')
        .and.resolveTo(mockTokenizer as unknown as hf.PreTrainedTokenizer),
      loadTextModel: jasmine
        .createSpy('loadTextModel')
        .and.resolveTo(mockTextModel as unknown as hf.PreTrainedModel),
      hasWebGpu: jasmine.createSpy('hasWebGpu').and.returnValue(true),
      getWebGpuDevice: jasmine
        .createSpy('getWebGpuDevice')
        .and.returnValue(mockGpuDevice),
      clearWebGpuDevice: jasmine.createSpy('clearWebGpuDevice'),
      baseFetch: baseFetchSpy,
      setFetch: jasmine
        .createSpy('setFetch')
        .and.callFake((fn: typeof fetch) => {
          configuredFetch = fn;
        }),
      postMessage: (message, transfer) => {
        postedMessages.push({ message, transfer });
      },
    };
  });

  it('should lazily load model on first embed, transfer Float32Array, and dispose tensors', async () => {
    const handler = new OpenClipEmbedderWorkerHandler(deps);

    expect(deps.loadTokenizer).not.toHaveBeenCalled();
    expect(deps.loadTextModel).not.toHaveBeenCalled();

    await handler.handleMessage({ type: 'embed', id: 1, text: 'sunset beach' });

    expect(deps.loadTokenizer).toHaveBeenCalledOnceWith(MODEL_NAME);
    expect(deps.loadTextModel).toHaveBeenCalledOnceWith(MODEL_NAME, {
      device: 'webgpu',
      dtype: 'fp32',
    });
    expect(mockTokenizer).toHaveBeenCalledWith('sunset beach', {
      padding: true,
      truncation: true,
    });
    expect(mockInputDispose).toHaveBeenCalledTimes(1);
    expect(mockOutputDispose).toHaveBeenCalledTimes(1);
    expect(mockNormalizedDispose).toHaveBeenCalledTimes(1);

    expect(postedMessages.length).toBe(1);
    expect(postedMessages[0].message).toEqual({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1, 0.2, 0.3]),
    });
    expect(postedMessages[0].transfer?.length).toBe(1);

    // Subsequent embed reuses the already loaded model
    await handler.handleMessage({ type: 'embed', id: 2, text: 'mountain' });
    expect(deps.loadTokenizer).toHaveBeenCalledTimes(1);
    expect(deps.loadTextModel).toHaveBeenCalledTimes(1);
    expect(postedMessages.length).toBe(2);
  });

  it('should handle tokenizer returning undefined without throwing during tensor cleanup', async () => {
    mockTokenizer.and.returnValue(undefined);
    const handler = new OpenClipEmbedderWorkerHandler(deps);

    await handler.handleMessage({ type: 'embed', id: 1, text: 'test' });

    expect(postedMessages[0].message).toEqual({
      type: 'embedResult',
      id: 1,
      embedding: new Float32Array([0.1, 0.2, 0.3]),
    });
  });

  it('should select wasm when WebGPU is unavailable and skip GPU device destruction on dispose', async () => {
    (deps.hasWebGpu as jasmine.Spy).and.returnValue(false);
    const handler = new OpenClipEmbedderWorkerHandler(deps);

    await handler.handleMessage({ type: 'embed', id: 1, text: 'test' });

    expect(deps.loadTextModel).toHaveBeenCalledWith(MODEL_NAME, {
      device: 'wasm',
      dtype: 'fp32',
    });

    await handler.handleMessage({ type: 'dispose' });

    expect(mockTextModel.dispose).toHaveBeenCalledTimes(1);
    expect(deps.getWebGpuDevice).not.toHaveBeenCalled();
    expect(mockGpuDevice.destroy).not.toHaveBeenCalled();
    expect(postedMessages[postedMessages.length - 1].message).toEqual({
      type: 'disposed',
    });
  });

  it('should forward AbortSignal to fetch and abort in-flight downloads on dispose', async () => {
    const modelDeferred = createDeferred<hf.PreTrainedModel>();
    (deps.loadTextModel as jasmine.Spy).and.returnValue(modelDeferred.promise);

    const handler = new OpenClipEmbedderWorkerHandler(deps);
    const embedPromise = handler.handleMessage({
      type: 'embed',
      id: 1,
      text: 'dogs',
    });

    expect(configuredFetch).not.toBeNull();
    await configuredFetch!('https://huggingface.co/model.onnx', {
      method: 'GET',
    });
    const fetchInit = baseFetchSpy.calls.mostRecent().args[1] as RequestInit;
    const signal = fetchInit.signal as AbortSignal;
    expect(signal.aborted).toBeFalse();

    const disposePromise = handler.handleMessage({ type: 'dispose' });
    expect(signal.aborted).toBeTrue();

    // Model finishes resolving after dispose was requested -> disposed immediately
    modelDeferred.resolve(mockTextModel as unknown as hf.PreTrainedModel);
    await Promise.all([embedPromise, disposePromise]);

    expect(mockTextModel.dispose).toHaveBeenCalledTimes(1);
    expect(mockGpuDevice.destroy).toHaveBeenCalledTimes(1);
    expect(deps.clearWebGpuDevice).toHaveBeenCalledTimes(1);
    expect(postedMessages).toEqual([
      { message: { type: 'disposed' }, transfer: undefined },
    ]);
  });

  it('should handle dispose when in-flight model load rejects due to abort', async () => {
    const modelDeferred = createDeferred<hf.PreTrainedModel>();
    (deps.loadTextModel as jasmine.Spy).and.returnValue(modelDeferred.promise);

    const handler = new OpenClipEmbedderWorkerHandler(deps);
    const embedPromise = handler.handleMessage({
      type: 'embed',
      id: 1,
      text: 'dogs',
    });

    const disposePromise = handler.handleMessage({ type: 'dispose' });
    modelDeferred.reject(new DOMException('Aborted', 'AbortError'));
    await Promise.all([embedPromise, disposePromise]);

    expect(mockTextModel.dispose).not.toHaveBeenCalled();
    expect(mockGpuDevice.destroy).toHaveBeenCalledTimes(1);
    expect(postedMessages).toEqual([
      { message: { type: 'disposed' }, transfer: undefined },
    ]);
  });

  it('should suppress embedResult when disposed while inference is running', async () => {
    const inferenceDeferred = createDeferred<{
      text_embeds: { normalize: () => { data: Float32Array } };
    }>();
    mockTextModel.and.returnValue(inferenceDeferred.promise);

    const handler = new OpenClipEmbedderWorkerHandler(deps);
    const embedPromise = handler.handleMessage({
      type: 'embed',
      id: 1,
      text: 'cat',
    });

    // Wait for model load to resolve and inference to start
    await Promise.resolve();
    await Promise.resolve();

    const disposePromise = handler.handleMessage({ type: 'dispose' });
    inferenceDeferred.resolve({
      text_embeds: {
        normalize: () => ({
          data: new Float32Array([0.5, 0.5]),
        }),
      },
    });
    await Promise.all([embedPromise, disposePromise]);

    expect(postedMessages).toEqual([
      { message: { type: 'disposed' }, transfer: undefined },
    ]);
  });

  it('should dispose loaded model and destroy WebGPU device on dispose', async () => {
    const handler = new OpenClipEmbedderWorkerHandler(deps);
    await handler.handleMessage({ type: 'embed', id: 1, text: 'beach' });
    postedMessages = [];

    await handler.handleMessage({ type: 'dispose' });

    expect(mockTextModel.dispose).toHaveBeenCalledTimes(1);
    expect(mockGpuDevice.destroy).toHaveBeenCalledTimes(1);
    expect(deps.clearWebGpuDevice).toHaveBeenCalledTimes(1);
    expect(postedMessages).toEqual([
      { message: { type: 'disposed' }, transfer: undefined },
    ]);
  });

  it('should handle dispose gracefully when no model was loaded, GPU device is missing, or cleanup throws', async () => {
    const handlerBeforeLoad = new OpenClipEmbedderWorkerHandler(deps);
    await handlerBeforeLoad.handleMessage({ type: 'dispose' });
    expect(postedMessages).toEqual([
      { message: { type: 'disposed' }, transfer: undefined },
    ]);

    // Error during embed after disposal
    postedMessages = [];
    await handlerBeforeLoad.handleMessage({ type: 'embed', id: 9, text: 'hi' });
    expect(postedMessages[0].message).toEqual({
      type: 'embedError',
      id: 9,
      error: 'CLIP embedder has been disposed',
    });

    // Missing WebGPU device on dispose
    postedMessages = [];
    (deps.getWebGpuDevice as jasmine.Spy).and.returnValue(undefined);
    const handlerMissingGpu = new OpenClipEmbedderWorkerHandler(deps);
    await handlerMissingGpu.handleMessage({ type: 'embed', id: 2, text: 'hi' });
    await handlerMissingGpu.handleMessage({ type: 'dispose' });
    expect(deps.clearWebGpuDevice).not.toHaveBeenCalled();

    // Throwing textModel.dispose() and throwing getWebGpuDevice()
    mockTextModel.dispose.and.rejectWith(new Error('session release failed'));
    (deps.getWebGpuDevice as jasmine.Spy).and.rejectWith(new Error('gpu lost'));
    const handlerFailingCleanup = new OpenClipEmbedderWorkerHandler(deps);
    await handlerFailingCleanup.handleMessage({
      type: 'embed',
      id: 3,
      text: 'hi',
    });
    postedMessages = [];
    await handlerFailingCleanup.handleMessage({ type: 'dispose' });
    expect(postedMessages).toEqual([
      { message: { type: 'disposed' }, transfer: undefined },
    ]);
  });

  it('should report embedError and allow retry after a transient model load failure', async () => {
    (deps.loadTextModel as jasmine.Spy).and.returnValues(
      Promise.reject(new Error('network timeout')),
      Promise.reject('string failure'),
      Promise.resolve(mockTextModel as unknown as hf.PreTrainedModel),
    );

    const handler = new OpenClipEmbedderWorkerHandler(deps);

    await handler.handleMessage({ type: 'embed', id: 1, text: 'first' });
    expect(postedMessages[0].message).toEqual({
      type: 'embedError',
      id: 1,
      error: 'network timeout',
    });

    await handler.handleMessage({ type: 'embed', id: 2, text: 'second' });
    expect(postedMessages[1].message).toEqual({
      type: 'embedError',
      id: 2,
      error: 'string failure',
    });

    await handler.handleMessage({ type: 'embed', id: 3, text: 'third' });
    expect(postedMessages[2].message).toEqual({
      type: 'embedResult',
      id: 3,
      embedding: new Float32Array([0.1, 0.2, 0.3]),
    });
    expect(deps.loadTextModel).toHaveBeenCalledTimes(3);
  });

  describe('createDefaultWorkerDeps', () => {
    let originalFetch: typeof hf.env.fetch;
    let originalWebGpu: typeof hf.env.backends.onnx.webgpu;

    beforeEach(() => {
      originalFetch = hf.env.fetch;
      originalWebGpu = hf.env.backends.onnx.webgpu;
    });

    afterEach(() => {
      hf.env.fetch = originalFetch;
      (hf.env.backends.onnx as { webgpu?: unknown }).webgpu = originalWebGpu;
    });

    it('should wire @huggingface/transformers loaders, navigator GPU detection, and WebGPU env cleanup', async () => {
      spyOn(hf.AutoTokenizer, 'from_pretrained').and.resolveTo(
        mockTokenizer as unknown as hf.PreTrainedTokenizer,
      );
      spyOn(hf.CLIPTextModelWithProjection, 'from_pretrained').and.resolveTo(
        mockTextModel as unknown as hf.PreTrainedModel,
      );

      const postMessageSpy = jasmine.createSpy('postMessage');
      const defaultDeps = createDefaultWorkerDeps(postMessageSpy);

      await defaultDeps.loadTokenizer(MODEL_NAME);
      expect(hf.AutoTokenizer.from_pretrained).toHaveBeenCalledWith(MODEL_NAME);

      await defaultDeps.loadTextModel(MODEL_NAME, {
        device: 'wasm',
        dtype: 'fp32',
      });
      expect(
        hf.CLIPTextModelWithProjection.from_pretrained,
      ).toHaveBeenCalledWith(MODEL_NAME, { device: 'wasm', dtype: 'fp32' });

      // hasWebGpu checks navigator
      const depsWithGpu = createDefaultWorkerDeps(postMessageSpy, {
        gpu: {},
      } as unknown as Navigator);
      expect(depsWithGpu.hasWebGpu()).toBeTrue();

      const depsWithoutNav = createDefaultWorkerDeps(postMessageSpy, null);
      expect(depsWithoutNav.hasWebGpu()).toBeFalse();

      // setFetch updates hf.env.fetch
      const customFetch = jasmine.createSpy<typeof fetch>('customFetch');
      defaultDeps.setFetch(customFetch);
      expect(hf.env.fetch).toBe(customFetch);

      // getWebGpuDevice / clearWebGpuDevice when webgpu env is present
      const fakeDevice = { destroy: jasmine.createSpy('destroy') };
      (hf.env.backends.onnx as { webgpu?: unknown }).webgpu = {
        device: fakeDevice,
      };
      expect(defaultDeps.getWebGpuDevice()).toBe(fakeDevice);
      defaultDeps.clearWebGpuDevice();
      expect(
        (hf.env.backends.onnx.webgpu as { device?: unknown }).device,
      ).toBeUndefined();

      // getWebGpuDevice / clearWebGpuDevice when webgpu env is absent
      (hf.env.backends.onnx as { webgpu?: unknown }).webgpu = undefined;
      expect(defaultDeps.getWebGpuDevice()).toBeUndefined();
      expect(() => defaultDeps.clearWebGpuDevice()).not.toThrow();
    });
  });
});
