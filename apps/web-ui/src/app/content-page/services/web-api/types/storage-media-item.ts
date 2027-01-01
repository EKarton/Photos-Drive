/** Provider-agnostic media details returned by the Web API storage endpoint. */
export interface StorageMediaItemDetails {
  thumbnailUrl: string;
  fullUrl: string;
  downloadUrl: string;
  mimeType: string;
  width?: number;
  height?: number;
}

export interface GetStorageMediaItemDetailsRequest {
  storageMediaItemId: string;
}

export type GetStorageMediaItemDetailsResponse = StorageMediaItemDetails;
