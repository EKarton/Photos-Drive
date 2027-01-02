import {
  BaseVectorStore,
  MediaItemEmbeddingQueryResult,
  QueryMediaItemEmbeddingRequest
} from './BaseVectorStore';

/** A distributed vector store that joins from other vector stores. */
export class DistributedVectorStore extends BaseVectorStore {
  private stores: BaseVectorStore[];

  constructor(stores: BaseVectorStore[]) {
    super();
    this.stores = stores;
  }

  override async getReleventMediaItemEmbeddings(
    query: QueryMediaItemEmbeddingRequest,
    options?: { abortController?: AbortController }
  ): Promise<MediaItemEmbeddingQueryResult[]> {
    const results = (
      await Promise.all(
        this.stores.map((store) =>
          store.getReleventMediaItemEmbeddings(query, options)
        )
      )
    ).flat();

    return results.sort((a, b) => b.score - a.score).slice(0, query.topK);
  }
}
