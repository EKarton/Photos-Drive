import {
  createDefaultWorkerDeps,
  OpenClipEmbedderWorkerHandler,
} from './open-clip-embedder.worker-handler';
import {
  ClipEmbedderWorkerRequest,
  ClipEmbedderWorkerResponse,
} from './open-clip-embedder.worker-protocol';

interface ClipWorkerGlobalScope {
  postMessage: (
    message: ClipEmbedderWorkerResponse,
    transfer?: Transferable[],
  ) => void;
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<ClipEmbedderWorkerRequest>) => void,
  ) => void;
}

const workerScope = self as unknown as ClipWorkerGlobalScope;

const handler = new OpenClipEmbedderWorkerHandler(
  createDefaultWorkerDeps((message, transfer) => {
    workerScope.postMessage(message, transfer);
  }),
);

workerScope.addEventListener('message', ({ data }) => {
  void handler.handleMessage(data);
});
