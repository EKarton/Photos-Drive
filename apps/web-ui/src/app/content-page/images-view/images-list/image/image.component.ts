import {
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { InViewportModule } from 'ng-in-viewport';

import { WINDOW } from '../../../../app.tokens';
import { HasFailedPipe } from '../../../../shared/results/pipes/has-failed.pipe';
import { IsPendingPipe } from '../../../../shared/results/pipes/is-pending.pipe';
import { toSuccess } from '../../../../shared/results/results';
import { mapResult } from '../../../../shared/results/utils/mapResult';
import { MediaItemUrls } from '../../../services/web-api/types/media-item';
import { ImageStore } from './image.store';

export interface ImageData {
  id: string;
  baseUrl: string;
  fileName: string;
  onClick: (event: MouseEvent) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

@Component({
  selector: 'app-image',
  imports: [InViewportModule, HasFailedPipe, IsPendingPipe],
  templateUrl: './image.component.html',
  providers: [ImageStore],
})
export class ImageComponent {
  readonly mediaItemId = input.required<string>();
  readonly fileName = input.required<string>();
  readonly width = input.required<number>();
  readonly height = input.required<number>();
  readonly urls = input<MediaItemUrls>();

  readonly selected = output<string>();

  private readonly imageStore = inject(ImageStore);
  private readonly window = inject(WINDOW);

  private readonly isInViewport = signal(false);

  readonly imageDataResult = computed(() => {
    const inlineUrls = this.urls();
    const urlsResult = inlineUrls
      ? toSuccess(inlineUrls)
      : this.imageStore.mediaItemUrls();

    return mapResult(urlsResult, (mediaUrls) => {
      return {
        baseUrl: mediaUrls.thumbnailUrl,
        onClick: (event: MouseEvent) => {
          if (event.ctrlKey) {
            this.openImageInNewTab(mediaUrls);
          } else {
            this.selected.emit(this.mediaItemId());
          }
        },
        onKeyDown: (event: KeyboardEvent) => {
          if (event.ctrlKey && event.key === 'Enter') {
            event.preventDefault();
            this.openImageInNewTab(mediaUrls);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            this.selected.emit(this.mediaItemId());
          }
        },
      };
    });
  });

  constructor() {
    effect(() => {
      if (this.isInViewport() && !this.urls()) {
        this.imageStore.loadMediaItemUrls(this.mediaItemId());
      }
    });
  }

  setIsInViewport(visible: boolean) {
    this.isInViewport.set(visible);
  }

  private openImageInNewTab(mediaUrls: MediaItemUrls) {
    this.window.open(mediaUrls.fullUrl, '_blank');
  }
}
