import { MediaItemEmbeddingId } from '../../../../../src/services/features/llm/vector_stores/BaseVectorStore';

describe('MediaItemEmbeddingId', () => {
  it('constructor sets vectorStoreId and objectId', () => {
    const id = new MediaItemEmbeddingId('store123', 'obj456');

    expect(id.vectorStoreId).toBe('store123');
    expect(id.objectId).toBe('obj456');
  });
});
