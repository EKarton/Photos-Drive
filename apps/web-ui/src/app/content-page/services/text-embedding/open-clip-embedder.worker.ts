import { ClipModelRunner, dispatchEmbedderRequest } from './clip-model-runner';
import { EmbedderWorkerRequest } from './open-clip-embedder.protocol';

const runner = new ClipModelRunner();

addEventListener('message', ({ data }: MessageEvent<EmbedderWorkerRequest>) => {
  void dispatchEmbedderRequest(runner, data, (message, transfer) => {
    postMessage(message, transfer ?? []);
  });
});
