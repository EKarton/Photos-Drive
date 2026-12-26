import type {
  PreTrainedModel,
  PreTrainedTokenizer,
  Tensor
} from '@huggingface/transformers';
import type { Config } from '../config.js';
import type { TextEmbedder } from './textEmbedder.js';

/**
 * Local ONNX CLIP text encoder matching Photos Drive's stored 768-dim
 * L2-normalized `clip-vit-large-patch14` image embeddings.
 *
 * `@huggingface/transformers` is loaded lazily on the first semantic search so
 * server startup and non-semantic tools stay fast.
 */
export class ClipTextEmbedder implements TextEmbedder {
  private readonly modelName: string;
  private readonly dtype: Config['clipDtype'];
  private readonly cacheDir: string;

  private loadPromise: Promise<[PreTrainedTokenizer, PreTrainedModel]> | null =
    null;

  constructor(options: {
    modelName: string;
    dtype: Config['clipDtype'];
    cacheDir: string;
  }) {
    this.modelName = options.modelName;
    this.dtype = options.dtype;
    this.cacheDir = options.cacheDir;
  }

  async embedText(text: string): Promise<number[]> {
    const [tokenizer, textModel] = await this.getModels();
    const inputs = tokenizer(text, { padding: true, truncation: true });
    const output = (await textModel(inputs)) as { text_embeds: Tensor };
    const normalized = output.text_embeds.normalize(2, -1);
    return Array.from(normalized.data as Float32Array);
  }

  private getModels(): Promise<[PreTrainedTokenizer, PreTrainedModel]> {
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const {
          AutoTokenizer,
          CLIPTextModelWithProjection,
          env: transformersEnv
        } = await import('@huggingface/transformers');

        transformersEnv.cacheDir = this.cacheDir;
        console.error(
          `Loading CLIP text model ${this.modelName} (cache: ${this.cacheDir})...`
        );

        return await Promise.all([
          AutoTokenizer.from_pretrained(this.modelName),
          CLIPTextModelWithProjection.from_pretrained(this.modelName, {
            dtype: this.dtype
          })
        ]);
      })().catch((error) => {
        // Allow retry if the download/load fails transiently.
        this.loadPromise = null;
        throw error;
      });
    }
    return this.loadPromise;
  }
}
