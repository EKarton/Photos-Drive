import { jest } from '@jest/globals';
import {
  BaseVectorStore,
  MediaItemEmbeddingId,
  QueryMediaItemEmbeddingRequest
} from '../../../../../src/services/features/llm/vector_stores/BaseVectorStore';
import { DistributedVectorStore } from '../../../../../src/services/features/llm/vector_stores/DistributedVectorStore';

class FakeVectorStore implements BaseVectorStore {
  public getReleventMediaItemEmbeddings =
    jest.fn<BaseVectorStore['getReleventMediaItemEmbeddings']>();
}

describe('DistributedVectorStore', () => {
  let stores: FakeVectorStore[];
  let distributedStore: DistributedVectorStore;

  const mockStore1Id = 'store-1';
  const mockStore2Id = 'store-2';

  const mockResult1 = {
    id: new MediaItemEmbeddingId(mockStore1Id, 'id1'),
    mediaItemId: { clientId: 'client1', objectId: 'obj1' },
    score: 0.95
  };
  const mockResult2 = {
    id: new MediaItemEmbeddingId(mockStore1Id, 'id2'),
    mediaItemId: { clientId: 'client1', objectId: 'obj2' },
    score: 0.92
  };
  const mockResult3 = {
    id: new MediaItemEmbeddingId(mockStore2Id, 'id3'),
    mediaItemId: { clientId: 'client2', objectId: 'obj3' },
    score: 0.98
  };
  const mockResult4 = {
    id: new MediaItemEmbeddingId(mockStore2Id, 'id4'),
    mediaItemId: { clientId: 'client2', objectId: 'obj4' },
    score: 0.88
  };

  beforeAll(() => {
    stores = [new FakeVectorStore(), new FakeVectorStore()];
    distributedStore = new DistributedVectorStore(stores);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('getReleventMediaItemEmbeddings', () => {
    it('should call getReleventMediaItemEmbeddings on all sub-stores and combine results in descending order', async () => {
      stores[0].getReleventMediaItemEmbeddings.mockResolvedValue([
        mockResult1,
        mockResult2
      ]);
      stores[1].getReleventMediaItemEmbeddings.mockResolvedValue([
        mockResult3,
        mockResult4
      ]);

      const query: QueryMediaItemEmbeddingRequest = {
        embedding: new Float32Array([1, 2, 3]),
        topK: 3
      };
      const results =
        await distributedStore.getReleventMediaItemEmbeddings(query);

      expect(stores[0].getReleventMediaItemEmbeddings).toHaveBeenCalledWith(
        query,
        undefined
      );
      expect(stores[1].getReleventMediaItemEmbeddings).toHaveBeenCalledWith(
        query,
        undefined
      );

      expect(results).toEqual([mockResult3, mockResult1, mockResult2]);
      expect(results).toHaveLength(3);
    });

    it('should handle one store rejecting a promise', async () => {
      stores[0].getReleventMediaItemEmbeddings.mockResolvedValue([mockResult1]);
      stores[1].getReleventMediaItemEmbeddings.mockRejectedValue(
        new Error('Network error')
      );

      const query: QueryMediaItemEmbeddingRequest = {
        embedding: new Float32Array([1, 2, 3]),
        topK: 2
      };

      await expect(
        distributedStore.getReleventMediaItemEmbeddings(query)
      ).rejects.toThrow('Network error');
    });
  });
});
