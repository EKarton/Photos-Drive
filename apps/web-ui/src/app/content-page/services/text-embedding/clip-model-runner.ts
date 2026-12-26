import {
  AutoTokenizer,
  CLIPTextModelWithProjection,
  env,
  PreTrainedModel,
  PreTrainedTokenizer,
  Tensor,
} from '@huggingface/transformers';

import {
  EmbedderWorkerRequest,
  EmbedderWorkerResponse,
  MODEL_NAME,
} from './open-clip-embedder.protocol';

type ComputeDevice = 'webgpu' | 'wasm';
type LoadedClipModels = readonly [PreTrainedTokenizer, PreTrainedModel];

const MODEL_DTYPE = 'fp32' as const;
const L2_NORM_ORDER = 2;
const LAST_DIMENSION = -1;

export type WorkerPostMessage = (
  message: EmbedderWorkerResponse,
  transfer?: Transferable[],
) => void;

interface Disposable {
  dispose(): void;
}

interface DestroyableDevice {
  destroy(): void;
}

function isDisposable(value: unknown): value is Disposable {
  return (
    typeof value === 'object' &&
    value !== null &&
    'dispose' in value &&
    typeof value.dispose === 'function'
  );
}

function isDestroyableDevice(value: unknown): value is DestroyableDevice {
  return (
    typeof value === 'object' &&
    value !== null &&
    'destroy' in value &&
    typeof value.destroy === 'function'
  );
}

function disposeRecord(record: unknown): void {
  if (typeof record !== 'object' || record === null) {
    return;
  }
  for (const value of Object.values(record)) {
    if (isDisposable(value)) {
      value.dispose();
    }
  }
}

/**
 * Loads the CLIP text encoder on demand, computes L2-normalized text embeddings,
 * and explicitly releases ONNX sessions, intermediate tensors, and WebGPU devices.
 */
export class ClipModelRunner {
  private loadPromise: Promise<LoadedClipModels> | null = null;
  private loadedModels: LoadedClipModels | null = null;
  private selectedDevice: ComputeDevice | null = null;
  private abortController: AbortController | null = null;
  private isDisposed = false;

  constructor(
    private readonly hasWebGpu: () => boolean = () => 'gpu' in navigator,
    private readonly baseFetch: typeof fetch = globalThis.fetch.bind(
      globalThis,
    ),
  ) {}

  get disposed(): boolean {
    return this.isDisposed;
  }

  async preload(): Promise<void> {
    if (this.isDisposed) {
      return;
    }
    await this.getModels();
  }

  async embed(text: string): Promise<Float32Array> {
    if (this.isDisposed) {
      throw new Error('CLIP embedder has been disposed');
    }

    const [tokenizer, textModel] = await this.getModels();
    const textInputs = tokenizer(text, { padding: true, truncation: true });

    let output: unknown;
    let normalized: Tensor | undefined;
    try {
      output = await textModel(textInputs, {});
      const { text_embeds } = output as { text_embeds: Tensor };
      normalized = text_embeds.normalize(L2_NORM_ORDER, LAST_DIMENSION);
      return new Float32Array(normalized.data as Float32Array);
    } finally {
      if (isDisposable(normalized)) {
        normalized.dispose();
      }
      disposeRecord(output);
      disposeRecord(textInputs);
    }
  }

  async dispose(): Promise<void> {
    this.isDisposed = true;
    this.abortController?.abort();
    this.abortController = null;

    const loaded = this.loadedModels;
    const inFlight = this.loadPromise;
    this.loadedModels = null;
    this.loadPromise = null;

    if (loaded) {
      await this.releaseModel(loaded[1]);
    } else if (inFlight) {
      await inFlight.catch(() => undefined);
    }

    await this.destroyWebGpuDevice();
  }

  private getModels(): Promise<LoadedClipModels> {
    if (!this.loadPromise) {
      this.loadPromise = this.loadModels().catch((error: unknown) => {
        this.loadPromise = null;
        throw error;
      });
    }
    return this.loadPromise;
  }

  private async loadModels(): Promise<LoadedClipModels> {
    console.log(`Loading ${MODEL_NAME}`);

    const device: ComputeDevice = this.hasWebGpu() ? 'webgpu' : 'wasm';
    this.selectedDevice = device;
    console.log('Device:', device);

    const abortController = new AbortController();
    this.abortController = abortController;
    env.fetch = (input: string | URL, init?: RequestInit) =>
      this.baseFetch(input, { ...init, signal: abortController.signal });

    const models: LoadedClipModels = await Promise.all([
      AutoTokenizer.from_pretrained(MODEL_NAME),
      CLIPTextModelWithProjection.from_pretrained(MODEL_NAME, {
        device,
        dtype: MODEL_DTYPE,
      }),
    ]);

    if (this.isDisposed) {
      await this.releaseModel(models[1]);
      throw new Error('CLIP embedder was disposed during model load');
    }

    this.loadedModels = models;
    console.log(`Loaded ${MODEL_NAME}`);
    return models;
  }

  private async releaseModel(model: PreTrainedModel): Promise<void> {
    try {
      await model.dispose();
    } catch (error: unknown) {
      console.warn('Failed to release CLIP model session:', error);
    }
  }

  private async destroyWebGpuDevice(): Promise<void> {
    if (this.selectedDevice !== 'webgpu') {
      return;
    }

    const webgpuEnv = env.backends.onnx.webgpu;
    if (!webgpuEnv) {
      return;
    }

    try {
      const device: unknown = await webgpuEnv.device;
      if (isDestroyableDevice(device)) {
        device.destroy();
        Reflect.deleteProperty(webgpuEnv, 'device');
      }
    } catch (error: unknown) {
      console.warn('Failed to destroy WebGPU device:', error);
    }
  }
}

/** Dispatches a single Web Worker request to a {@link ClipModelRunner}. */
export async function dispatchEmbedderRequest(
  runner: Pick<ClipModelRunner, 'preload' | 'embed' | 'dispose' | 'disposed'>,
  request: EmbedderWorkerRequest,
  postMessage: WorkerPostMessage,
): Promise<void> {
  if (request.type === 'preload') {
    try {
      await runner.preload();
    } catch (error: unknown) {
      if (!runner.disposed) {
        console.warn('Failed to preload CLIP model:', error);
      }
    }
    return;
  }

  if (request.type === 'dispose') {
    await runner.dispose();
    postMessage({ type: 'disposed' });
    return;
  }

  try {
    const embedding = await runner.embed(request.text);
    if (!runner.disposed) {
      postMessage({ type: 'embedResult', id: request.id, embedding }, [
        embedding.buffer,
      ]);
    }
  } catch (error: unknown) {
    if (!runner.disposed) {
      const message = error instanceof Error ? error.message : String(error);
      postMessage({ type: 'embedError', id: request.id, error: message });
    }
  }
}
