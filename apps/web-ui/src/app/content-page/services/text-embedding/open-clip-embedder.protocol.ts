export const MODEL_NAME = 'Xenova/clip-vit-large-patch14';

export type EmbedderWorkerRequest =
  | { readonly type: 'preload' }
  | { readonly type: 'embed'; readonly id: number; readonly text: string }
  | { readonly type: 'dispose' };

export type EmbedderWorkerResponse =
  | {
      readonly type: 'embedResult';
      readonly id: number;
      readonly embedding: Float32Array;
    }
  | { readonly type: 'embedError'; readonly id: number; readonly error: string }
  | { readonly type: 'disposed' };
