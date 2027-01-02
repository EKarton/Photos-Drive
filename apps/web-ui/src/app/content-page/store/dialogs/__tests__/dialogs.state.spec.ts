import { ChatDialogRequest } from '../../../chat-dialog/chat-dialog.request';
import {
  BaseDialogRequest,
  DialogState,
  initialState,
  selectDialogState,
  selectTopDialogRequest,
} from '../dialogs.state';

class OtherDialogRequest implements BaseDialogRequest {
  readonly name = 'other';
}

describe('Dialogs Selectors', () => {
  it('should select the entire Dialog state', () => {
    const result = selectDialogState.projector({ ...initialState });

    expect(result).toEqual(initialState);
  });

  describe('selectTopDialogRequest', () => {
    it('should return the request when the first request in the queue is an instance of the given ctor', () => {
      const request = new ChatDialogRequest();
      const state: DialogState = {
        requests: [request],
      };

      const selector = selectTopDialogRequest(ChatDialogRequest);
      const result = selector.projector(state);

      expect(result).toBe(request);
    });

    it('should return null when the first request in the queue is not an instance of the given ctor', () => {
      const request = new OtherDialogRequest();
      const state: DialogState = {
        requests: [request],
      };

      const selector = selectTopDialogRequest(ChatDialogRequest);
      const result = selector.projector(state);

      expect(result).toBeNull();
    });

    it('should return null when requests queue is empty', () => {
      const state: DialogState = {
        requests: [],
      };

      const selector = selectTopDialogRequest(ChatDialogRequest);
      const result = selector.projector(state);

      expect(result).toBeNull();
    });
  });
});
