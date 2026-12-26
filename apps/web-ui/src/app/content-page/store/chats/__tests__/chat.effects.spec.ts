import { TestBed } from '@angular/core/testing';
import { Actions } from '@ngrx/effects';
import { provideMockActions } from '@ngrx/effects/testing';
import { Action } from '@ngrx/store';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../auth/store';
import { toPending, toSuccess } from '../../../../shared/results/results';
import {
  BotMessage,
  ChatAgentService,
} from '../../../services/chat-agent/chat-agent.service';
import { OpenClipEmbedderService } from '../../../services/text-embedding/open-clip-embedder.service';
import * as chatActions from '../chats.actions';
import { ChatsEffects } from '../chats.effects';

describe('ChatsEffects', () => {
  let actions$: Actions;
  let effects: ChatsEffects;
  let store: MockStore;
  let chatAgentServiceSpy: jasmine.SpyObj<ChatAgentService>;
  let openClipEmbedderServiceSpy: jasmine.SpyObj<OpenClipEmbedderService>;

  beforeEach(() => {
    chatAgentServiceSpy = jasmine.createSpyObj('ChatAgentService', [
      'clearMemory',
      'getAgentResponse',
    ]);
    openClipEmbedderServiceSpy = jasmine.createSpyObj(
      'OpenClipEmbedderService',
      ['preload'],
    );

    TestBed.configureTestingModule({
      providers: [
        ChatsEffects,
        provideMockActions(() => actions$),
        provideMockStore({
          selectors: [{ selector: authState.selectAuthToken, value: '' }],
        }),
        { provide: ChatAgentService, useValue: chatAgentServiceSpy },
        {
          provide: OpenClipEmbedderService,
          useValue: openClipEmbedderServiceSpy,
        },
      ],
    });

    effects = TestBed.inject(ChatsEffects);
    store = TestBed.inject(MockStore);
  });

  describe('preloadClipEmbedder$', () => {
    it('should not preload while unauthenticated and preload once after login', () => {
      const sub = effects.preloadClipEmbedder$.subscribe();

      expect(openClipEmbedderServiceSpy.preload).not.toHaveBeenCalled();

      store.overrideSelector(authState.selectAuthToken, 'access-token-1');
      store.refreshState();

      expect(openClipEmbedderServiceSpy.preload).toHaveBeenCalledTimes(1);

      // Subsequent token updates do not trigger duplicate preloads
      store.overrideSelector(authState.selectAuthToken, 'access-token-2');
      store.refreshState();

      expect(openClipEmbedderServiceSpy.preload).toHaveBeenCalledTimes(1);
      sub.unsubscribe();
    });
  });

  describe('startNewChat$', () => {
    it('should call clearMemory and not dispatch any action', (done) => {
      actions$ = of(chatActions.startNewChat);

      effects.startNewChat$.subscribe(() => {
        expect(chatAgentServiceSpy.clearMemory).toHaveBeenCalled();
        done();
      });
    });
  });

  describe('sendMessage$', () => {
    it('should call getAgentResponse and dispatch addOrUpdateBotMessage actions', () => {
      const botMessage: BotMessage = { content: 'Hi there', mediaItemIds: [] };
      chatAgentServiceSpy.getAgentResponse.and.returnValue(of(botMessage));

      actions$ = of(chatActions.sendUserMessage({ userInput: 'Hi' }));

      const actions: Action[] = [];
      effects.sendMessage$.subscribe((action) => {
        actions.push(action);
      });

      expect(chatAgentServiceSpy.getAgentResponse).toHaveBeenCalledWith('Hi');
      expect(actions[0]).toEqual(
        jasmine.objectContaining({
          id: jasmine.any(String),
          botMessage: toPending(),
          type: '[Chats] Adds or updates a bot message',
        }),
      );
      expect(actions[1]).toEqual(
        jasmine.objectContaining({
          id: jasmine.any(String),
          botMessage: toSuccess({
            content: 'Hi there',
            mediaItemIds: [],
          }),
          type: '[Chats] Adds or updates a bot message',
        }),
      );
    });
  });
});
