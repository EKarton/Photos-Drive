import { createHash } from 'crypto';
import { mock } from 'jest-mock-extended';
import { ConfigStore } from '../../../../../src/services/core/config/ConfigStore';
import {
  CloudinaryClient,
  parseCloudinaryMediaItemId,
  signCloudinaryDeliveryPath
} from '../../../../../src/services/core/storage/cloudinary/CloudinaryClient';
import {
  CloudinaryClientsRepository,
  NoCloudinaryClientFoundError
} from '../../../../../src/services/core/storage/cloudinary/CloudinaryClientsRepository';

describe('CloudinaryClient & CloudinaryClientsRepository', () => {
  it('signs delivery paths using Cloudinary 32-char SHA-256 long URL signature', () => {
    const pathToSign =
      'c_fill,w_300,h_250/e_grayscale/sample-authenticated.png';
    const apiSecret = 'abcd';
    const expected = createHash('sha256')
      .update(`${pathToSign}${apiSecret}`)
      .digest('base64')
      .slice(0, 32)
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

    const sig = signCloudinaryDeliveryPath(pathToSign, apiSecret);
    expect(sig).toEqual(expected);
    expect(sig).toHaveLength(32);
  });

  it('parses valid Cloudinary media item IDs and rejects invalid ones', () => {
    expect(parseCloudinaryMediaItemId('image:pd_abc123')).toEqual({
      resourceType: 'image',
      publicId: 'pd_abc123'
    });
    expect(parseCloudinaryMediaItemId('video:pd_xyz789')).toEqual({
      resourceType: 'video',
      publicId: 'pd_xyz789'
    });

    expect(() => parseCloudinaryMediaItemId('no_colon')).toThrow(
      /Invalid Cloudinary media item ID/
    );
    expect(() => parseCloudinaryMediaItemId('raw:pd_123')).toThrow(
      /Invalid Cloudinary media item ID/
    );
    expect(() => parseCloudinaryMediaItemId('image:')).toThrow(
      /Invalid Cloudinary media item ID/
    );
  });

  it('generates signed URLs for images and videos', () => {
    const client = new CloudinaryClient(
      'Main Cloud',
      'demo_cloud',
      'api_key_1',
      'api_secret_1'
    );

    expect(client.getName()).toEqual('Main Cloud');
    expect(client.getCloudName()).toEqual('demo_cloud');
    expect(client.getApiKey()).toEqual('api_key_1');

    const rawUrl = client.buildSignedUrl('image', '', 'pd_raw.jpg');
    expect(rawUrl).toMatch(
      /^https:\/\/res\.cloudinary\.com\/demo_cloud\/image\/authenticated\/s--[\w-]{32}--\/pd_raw\.jpg$/
    );

    const imgDetails = client.getStorageMediaItemDetails('image:pd_123');
    expect(imgDetails.mimeType).toEqual('image/jpeg');
    expect(imgDetails.thumbnailUrl).toContain('/image/authenticated/s--');
    expect(imgDetails.thumbnailUrl).toContain(
      '/c_limit,f_auto,h_512,q_auto,w_512/pd_123.jpg'
    );
    expect(imgDetails.fullUrl).toContain('/f_auto,q_auto/pd_123.jpg');
    expect(imgDetails.downloadUrl).toContain('/fl_attachment/pd_123.jpg');

    const vidDetails = client.getStorageMediaItemDetails('video:pd_456');
    expect(vidDetails.mimeType).toEqual('video/mp4');
    expect(vidDetails.thumbnailUrl).toContain(
      '/c_limit,f_jpg,h_512,q_auto,so_auto,w_512/pd_456.jpg'
    );
    expect(vidDetails.fullUrl).toContain('/f_mp4,q_auto/pd_456.mp4');
    expect(vidDetails.downloadUrl).toContain(
      '/f_mp4,fl_attachment,q_auto/pd_456.mp4'
    );
  });

  it('generates resized image and video poster URLs', () => {
    const client = new CloudinaryClient('Cloud', 'demo', 'k', 's');

    const imgNoSize = client.getResizedImageUrl('image:pd_1');
    expect(imgNoSize).toContain('/f_jpg,q_auto/pd_1.jpg');

    const imgSized = client.getResizedImageUrl('image:pd_1', 384, 384);
    expect(imgSized).toContain('/c_limit,h_384,f_jpg,q_auto,w_384/pd_1.jpg');

    const vidSized = client.getResizedImageUrl('video:pd_2', 800, 600);
    expect(vidSized).toContain('/video/authenticated/s--');
    expect(vidSized).toContain(
      '/c_limit,h_600,f_jpg,q_auto,so_auto,w_800/pd_2.jpg'
    );
  });

  it('builds repository from ConfigStore and throws for unknown IDs', async () => {
    const vault = mock<ConfigStore>();
    vault.getCloudinaryConfigs.mockResolvedValue([
      {
        id: 'cld_1',
        name: 'Cloud 1',
        cloudName: 'demo_cloud',
        apiKey: 'key1',
        apiSecret: 'secret1',
        reservedCredits: 5
      }
    ]);

    const repo = await CloudinaryClientsRepository.buildFromVault(vault);
    expect(repo.getCloudinaryClients()).toHaveLength(1);
    expect(repo.getCloudinaryClientById('cld_1').getCloudName()).toEqual(
      'demo_cloud'
    );
    expect(() => repo.getCloudinaryClientById('missing')).toThrow(
      NoCloudinaryClientFoundError
    );
  });
});
