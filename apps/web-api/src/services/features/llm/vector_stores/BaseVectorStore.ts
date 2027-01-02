import { MediaItemId } from '../../../core/media_items/MediaItems';

export class MediaItemEmbeddingId {
  readonly vectorStoreId: string;
  readonly objectId: string;

  constructor(vectorStoreId: string, objectId: string) {
    this.vectorStoreId = vectorStoreId;
    this.objectId = objectId;
  }
}

export interface MediaItemEmbedding {
  readonly id: MediaItemEmbeddingId;
  readonly mediaItemId: MediaItemId;
}

export interface QueryMediaItemEmbeddingRequest {
  readonly embedding: Float32Array;
  readonly startDateTaken?: Date;
  readonly endDateTaken?: Date;
  readonly withinMediaItemIds?: MediaItemId[];
  readonly topK: number;
}

export type MediaItemEmbeddingQueryResult = MediaItemEmbedding & {
  score: number;
};

export abstract class BaseVectorStore {
  abstract getReleventMediaItemEmbeddings(
    query: QueryMediaItemEmbeddingRequest,
    options?: { abortController?: AbortController }
  ): Promise<MediaItemEmbeddingQueryResult[]>;
}
