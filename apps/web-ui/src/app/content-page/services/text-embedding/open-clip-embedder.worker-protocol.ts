export const MODEL_NAME = 'Xenova/clip-vit-large-patch14';

export type ClipEmbedderWorkerRequest =
  { type: 'embed'; id: number; text: string } | { type: 'dispose' };

export type ClipEmbedderWorkerResponse =
  | { type: 'embedResult'; id: number; embedding: Float32Array }
  | { type: 'embedError'; id: number; error: string }
  | { type: 'disposed' };
