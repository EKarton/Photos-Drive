import { inject, Injectable } from '@angular/core';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import { filter, map, startWith, switchMap, take, tap } from 'rxjs/operators';

import { authState } from '../../../auth/store';
import { Result, toPending } from '../../../shared/results/results';
import { toResult } from '../../../shared/results/rxjs/toResult';
import {
  BotMessage,
  ChatAgentService,
} from '../../services/chat-agent/chat-agent.service';
import { OpenClipEmbedderService } from '../../services/text-embedding/open-clip-embedder.service';
import {
  addOrUpdateBotMessage,
  sendUserMessage,
  startNewChat,
} from './chats.actions';

@Injectable()
export class ChatsEffects {
  private readonly actions$ = inject(Actions);
  private readonly store = inject(Store);
  private readonly chatAgentService = inject(ChatAgentService);
  private readonly openClipEmbedderService = inject(OpenClipEmbedderService);

  preloadClipEmbedder$ = createEffect(
    () => {
      return this.store.select(authState.selectAuthToken).pipe(
        filter((accessToken) => accessToken.length > 0),
        take(1),
        tap(() => {
          this.openClipEmbedderService.preload();
        }),
      );
    },
    { dispatch: false },
  );

  startNewChat$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(startNewChat),
        tap(() => {
          this.chatAgentService.clearMemory();
        }),
      );
    },
    { dispatch: false },
  );

  sendMessage$ = createEffect(() => {
    return this.actions$.pipe(
      ofType(sendUserMessage),
      switchMap(({ userInput }) => {
        const messageId = crypto.randomUUID();
        return this.chatAgentService.getAgentResponse(userInput).pipe(
          toResult(),
          startWith(toPending<BotMessage>()),
          map((botMessage: Result<BotMessage>) =>
            addOrUpdateBotMessage({ id: messageId, botMessage }),
          ),
        );
      }),
    );
  });
}
