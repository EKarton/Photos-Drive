import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  Signal,
  viewChild,
} from '@angular/core';

import { NAVIGATOR } from '../../app.tokens';
import { HasFailedPipe } from '../../shared/results/pipes/has-failed.pipe';
import { HasSucceededPipe } from '../../shared/results/pipes/has-succeeded.pipe';
import { IsPendingPipe } from '../../shared/results/pipes/is-pending.pipe';
import { Result } from '../../shared/results/results';
import { combineResults2 } from '../../shared/results/utils/combineResults2';
import { GPhotosMediaItem } from '../services/web-api/types/gphotos-media-item';
import { MediaViewerStore } from './media-viewer.store';

/** The details to display to the UI. */
interface MediaDetails {
  url: string;
  downloadUrl: string;
  mimeType: string;
  imageAlt: string;
  fileName: string;
  formattedDate: string;
  locationName?: string;
  locationUrl?: string;
}

@Component({
  selector: 'app-content-media-viewer',
  imports: [CommonModule, IsPendingPipe, HasFailedPipe, HasSucceededPipe],
  templateUrl: './media-viewer.component.html',
  providers: [MediaViewerStore],
})
export class MediaViewerComponent implements AfterViewInit {
  readonly mediaItemId = input.required<string>();
  readonly closed = output<void>();

  private readonly navigator = inject(NAVIGATOR);
  private readonly mediaViewerStore = inject(MediaViewerStore);

  private readonly modal =
    viewChild.required<ElementRef<HTMLDialogElement>>('modal');

  readonly isShareSupported = !!this.navigator.share;

  readonly mediaDetailsResult: Signal<Result<MediaDetails>> = computed(() => {
    return combineResults2(
      this.mediaViewerStore.mediaItemResult(),
      this.mediaViewerStore.gMediaItemResult(),
      (mediaItem, gMediaItem) => {
        return {
          url: getUrl(gMediaItem),
          downloadUrl: getDownloadUrl(gMediaItem),
          mimeType: gMediaItem.mimeType,
          imageAlt: `Image of ${mediaItem.fileName}`,
          fileName: mediaItem.fileName,
          formattedDate: mediaItem.dateTaken.toLocaleString(undefined, {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          }),
          locationName: mediaItem.location
            ? `@ ${mediaItem.location.latitude}, ${mediaItem.location.longitude}`
            : undefined,
          locationUrl: mediaItem.location
            ? `https://www.google.com/maps/place/${mediaItem.location.latitude},${mediaItem.location.longitude}`
            : undefined,
        };
      },
    );
  });

  constructor() {
    effect(() => {
      this.mediaViewerStore.loadDetails(this.mediaItemId());
    });
  }

  share(url: string, fileName: string) {
    const shareData = {
      title: fileName,
      text: 'Photo from Photos Drive',
      url,
    };

    if (this.navigator.canShare(shareData)) {
      this.navigator.share(shareData);
    } else {
      console.error(`Data ${shareData} cannot be shared.`);
    }
  }

  closeDialog() {
    this.closed.emit();
  }

  ngAfterViewInit(): void {
    this.modal().nativeElement.showModal();
  }
}

function getUrl(gMediaItem: GPhotosMediaItem): string {
  if (gMediaItem.mimeType.startsWith('image')) {
    return `${gMediaItem.baseUrl}=w${gMediaItem.mediaMetadata.width}-h${gMediaItem.mediaMetadata.height}`;
  }

  return `${gMediaItem.baseUrl}=dv`;
}

function getDownloadUrl(gMediaItem: GPhotosMediaItem): string {
  if (gMediaItem.mimeType.startsWith('image')) {
    return `${gMediaItem.baseUrl}=d`;
  }

  return `${gMediaItem.baseUrl}=dv`;
}
