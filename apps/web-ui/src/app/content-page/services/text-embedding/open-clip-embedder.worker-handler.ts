import {
  AutoTokenizer,
  CLIPTextModelWithProjection,
  env,
  PreTrainedModel,
  PreTrainedTokenizer,
  Tensor,
} from '@huggingface/transformers';

import {
  ClipEmbedderWorkerRequest,
  ClipEmbedderWorkerResponse,
  MODEL_NAME,
} from './open-clip-embedder.worker-protocol';

export interface DestroyableGpuDevice {
  destroy: () => void;
}

export interface ClipEmbedderWorkerDeps {
  loadTokenizer: (modelName: string) => Promise<PreTrainedTokenizer>;
  loadTextModel: (
    modelName: string,
    options: { device: 'webgpu' | 'wasm'; dtype: 'fp32' },
  ) => Promise<PreTrainedModel>;
  hasWebGpu: () => boolean;
  getWebGpuDevice: () =>
    | DestroyableGpuDevice
    | Promise<DestroyableGpuDevice | undefined>
    | undefined;
  clearWebGpuDevice: () => void;
  baseFetch: typeof fetch;
  setFetch: (fetchFn: typeof fetch) => void;
  postMessage: (
    message: ClipEmbedderWorkerResponse,
    transfer?: Transferable[],
  ) => void;
}

interface DisposableLike {
  dispose: () => void;
}

function disposeValue(value: unknown): void {
  if (
    value &&
    typeof value === 'object' &&
    'dispose' in value &&
    typeof (value as DisposableLike).dispose === 'function'
  ) {
    (value as DisposableLike).dispose();
  }
}

function disposeTensorMap(map: unknown): void {
  if (map && typeof map === 'object') {
    for (const value of Object.values(map)) {
      disposeValue(value);
    }
  }
}

export function createDefaultWorkerDeps(
  postMessage: ClipEmbedderWorkerDeps['postMessage'],
  globalNavigator: Navigator | null = navigator,
  baseFetch: typeof fetch = globalThis.fetch.bind(globalThis),
): ClipEmbedderWorkerDeps {
  return {
    loadTokenizer: (modelName) => AutoTokenizer.from_pretrained(modelName),
    loadTextModel: (modelName, options) =>
      CLIPTextModelWithProjection.from_pretrained(modelName, options),
    hasWebGpu: () => globalNavigator !== null && 'gpu' in globalNavigator,
    getWebGpuDevice: () =>
      env.backends.onnx.webgpu?.device as
        | DestroyableGpuDevice
        | Promise<DestroyableGpuDevice | undefined>
        | undefined,
    clearWebGpuDevice: () => {
      if (env.backends.onnx.webgpu) {
        (env.backends.onnx.webgpu as { device?: unknown }).device = undefined;
      }
    },
    baseFetch,
    setFetch: (fetchFn) => {
      env.fetch = fetchFn;
    },
    postMessage,
  };
}

export class OpenClipEmbedderWorkerHandler {
  private modelsPromise: Promise<
    [PreTrainedTokenizer, PreTrainedModel]
  > | null = null;
  private loadedModels: [PreTrainedTokenizer, PreTrainedModel] | null = null;
  private selectedDevice: 'webgpu' | 'wasm' | null = null;
  private loadAbortController: AbortController | null = null;
  private disposed = false;

  constructor(private readonly deps: ClipEmbedderWorkerDeps) {}

  async handleMessage(message: ClipEmbedderWorkerRequest): Promise<void> {
    if (message.type === 'dispose') {
      await this.handleDispose();
      return;
    }

    await this.handleEmbed(message.id, message.text);
  }

  private async handleEmbed(id: number, text: string): Promise<void> {
    if (this.disposed) {
      this.deps.postMessage({
        type: 'embedError',
        id,
        error: 'CLIP embedder has been disposed',
      });
      return;
    }

    try {
      const [tokenizer, textModel] = await this.getModels();
      const textInputs = tokenizer(text, {
        padding: true,
        truncation: true,
      });

      let output: unknown;
      let normalized: Tensor | undefined;
      let embedding: Float32Array;
      try {
        output = await textModel(textInputs, {});
        const { text_embeds } = output as { text_embeds: Tensor };
        normalized = text_embeds.normalize(2, -1);
        embedding = new Float32Array(normalized.data as Float32Array);
      } finally {
        disposeValue(normalized);
        disposeTensorMap(output);
        disposeTensorMap(textInputs);
      }

      if (!this.disposed) {
        this.deps.postMessage({ type: 'embedResult', id, embedding }, [
          embedding.buffer,
        ]);
      }
    } catch (error) {
      if (!this.disposed) {
        this.deps.postMessage({
          type: 'embedError',
          id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async handleDispose(): Promise<void> {
    this.disposed = true;
    this.loadAbortController?.abort();
    this.loadAbortController = null;

    const loaded = this.loadedModels;
    const inFlight = this.modelsPromise;
    this.loadedModels = null;
    this.modelsPromise = null;

    if (loaded) {
      await this.disposeModel(loaded[1]);
    } else if (inFlight) {
      // Wait for the in-flight load to reject or complete its post-dispose cleanup.
      await inFlight.catch(() => undefined);
    }

    await this.destroyWebGpuDevice();
    this.deps.postMessage({ type: 'disposed' });
  }

  private getModels(): Promise<[PreTrainedTokenizer, PreTrainedModel]> {
    if (!this.modelsPromise) {
      this.modelsPromise = this.loadModels().catch((error) => {
        this.modelsPromise = null;
        throw error;
      });
    }

    return this.modelsPromise;
  }

  private async loadModels(): Promise<[PreTrainedTokenizer, PreTrainedModel]> {
    console.log(`Loading ${MODEL_NAME}`);

    const device = this.deps.hasWebGpu() ? 'webgpu' : 'wasm';
    this.selectedDevice = device;
    console.log('Device:', device);

    const abortController = new AbortController();
    this.loadAbortController = abortController;
    this.deps.setFetch((input, init) =>
      this.deps.baseFetch(input, {
        ...init,
        signal: abortController.signal,
      }),
    );

    const models = await Promise.all([
      this.deps.loadTokenizer(MODEL_NAME),
      this.deps.loadTextModel(MODEL_NAME, {
        device,
        dtype: 'fp32',
      }),
    ]);

    if (this.disposed) {
      await this.disposeModel(models[1]);
      throw new Error('CLIP embedder was disposed during model load');
    }

    this.loadedModels = models;
    console.log(`Loaded ${MODEL_NAME}`);
    return models;
  }

  private async disposeModel(textModel: PreTrainedModel): Promise<void> {
    try {
      await textModel.dispose();
    } catch {
      // Ignore errors while releasing ONNX sessions during teardown.
    }
  }

  private async destroyWebGpuDevice(): Promise<void> {
    if (this.selectedDevice !== 'webgpu') {
      return;
    }

    try {
      const device = await this.deps.getWebGpuDevice();
      if (device) {
        device.destroy();
        this.deps.clearWebGpuDevice();
      }
    } catch {
      // Ignore errors when cleaning up an uninitialized or lost WebGPU device.
    }
  }
}
