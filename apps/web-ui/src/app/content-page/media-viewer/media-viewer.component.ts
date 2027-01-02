import { CommonModule } from '@angular/common';
import {
  afterNextRender,
  AfterViewInit,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  OnInit,
  output,
  Signal,
  signal,
  viewChild,
} from '@angular/core';

import { NAVIGATOR } from '../../app.tokens';
import { HasFailedPipe } from '../../shared/results/pipes/has-failed.pipe';
import { HasSucceededPipe } from '../../shared/results/pipes/has-succeeded.pipe';
import { IsPendingPipe } from '../../shared/results/pipes/is-pending.pipe';
import { Result, toPending } from '../../shared/results/results';
import { combineResults2 } from '../../shared/results/utils/combineResults2';
import { GPhotosMediaItem } from '../services/web-api/types/gphotos-media-item';
import { MediaItem } from '../services/web-api/types/media-item';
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

/** A single slide rendered inside the horizontal media viewer carousel. */
interface MediaViewerSlide {
  id: string;
  isActive: boolean;
  isWithinWindow: boolean;
  detailsResult: Result<MediaDetails>;
}

@Component({
  selector: 'app-content-media-viewer',
  imports: [CommonModule, IsPendingPipe, HasFailedPipe, HasSucceededPipe],
  templateUrl: './media-viewer.component.html',
  styleUrl: './media-viewer.component.scss',
  providers: [MediaViewerStore],
  host: {
    '(window:keydown)': 'navigateByKey($event)',
    '(window:resize)': 'alignCarouselToActiveIndex()',
  },
})
export class MediaViewerComponent implements OnInit, AfterViewInit {
  readonly mediaItemIds = input.required<string[]>();
  readonly initialMediaItemId = input.required<string>();
  readonly hasMore = input(false);
  readonly isLoadingMore = input(false);
  readonly loadMoreError = input<Error | undefined>(undefined);

  readonly loadMore = output<void>();
  readonly closed = output<void>();

  private readonly navigator = inject(NAVIGATOR);
  private readonly mediaViewerStore = inject(MediaViewerStore);
  private readonly injector = inject(Injector);

  private readonly modal =
    viewChild.required<ElementRef<HTMLDialogElement>>('modal');
  private readonly carouselContainer =
    viewChild.required<ElementRef<HTMLDivElement>>('carouselContainer');

  private scrollingToIndex: number | null = null;

  readonly isShareSupported = !!this.navigator.share;
  readonly activeIndex = signal(0);

  readonly displayedMediaItemIds = computed(() => {
    const ids = this.mediaItemIds();
    const initialId = this.initialMediaItemId();
    return ids.includes(initialId) ? ids : [initialId];
  });

  readonly totalSlides = computed(
    () => this.displayedMediaItemIds().length + (this.hasMore() ? 1 : 0),
  );

  readonly isOnLoadMoreSlide = computed(
    () =>
      this.hasMore() &&
      this.activeIndex() === this.displayedMediaItemIds().length,
  );

  readonly counterText = computed(
    () =>
      `${this.activeIndex() + 1} / ${this.displayedMediaItemIds().length}${this.hasMore() ? '+' : ''}`,
  );

  readonly hasPrevious = computed(() => this.activeIndex() > 0);
  readonly hasNext = computed(
    () => this.activeIndex() < this.totalSlides() - 1,
  );

  readonly slides: Signal<MediaViewerSlide[]> = computed(() => {
    const ids = this.displayedMediaItemIds();
    const currentIndex = this.activeIndex();
    const items = this.mediaViewerStore.items();

    return ids.map((id, index) => {
      const isActive = index === currentIndex;
      const isWithinWindow = Math.abs(index - currentIndex) <= 1;
      const itemState = items[id];
      const detailsResult =
        isWithinWindow && itemState
          ? combineResults2(
              itemState.mediaItemResult,
              itemState.gMediaItemResult,
              toMediaDetails,
            )
          : toPending<MediaDetails>();

      return {
        id,
        isActive,
        isWithinWindow,
        detailsResult,
      };
    });
  });

  readonly activeMediaDetailsResult: Signal<Result<MediaDetails>> = computed(
    () => {
      const currentSlides = this.slides();
      const index = this.activeIndex();
      if (index >= currentSlides.length) {
        return toPending<MediaDetails>();
      }
      return currentSlides[index].detailsResult;
    },
  );

  constructor() {
    effect(() => {
      const ids = this.displayedMediaItemIds();
      const total = this.totalSlides();
      const currentIndex = this.activeIndex();

      if (currentIndex >= total) {
        const clampedIndex = total - 1;
        this.activeIndex.set(clampedIndex);
        this.preloadWindow(ids, clampedIndex);
        this.alignCarouselToActiveIndex();
        return;
      }

      this.preloadWindow(ids, Math.min(currentIndex, ids.length - 1));

      if (
        this.hasMore() &&
        currentIndex >= ids.length - 1 &&
        !this.isLoadingMore() &&
        !this.loadMoreError()
      ) {
        this.loadMore.emit();
      }
    });
  }

  ngOnInit(): void {
    const ids = this.displayedMediaItemIds();
    const startIndex = ids.indexOf(this.initialMediaItemId());
    this.scrollingToIndex = startIndex;
    this.activeIndex.set(startIndex);
    this.preloadWindow(ids, startIndex);
  }

  ngAfterViewInit(): void {
    this.modal().nativeElement.showModal();
    afterNextRender(
      () => {
        this.alignCarouselToActiveIndex();
      },
      { injector: this.injector },
    );
  }

  share(url: string, fileName: string): void {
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

  closeDialog(): void {
    this.closed.emit();
  }

  requestMore(): void {
    this.loadMore.emit();
  }

  showPrevious(): void {
    if (this.hasPrevious()) {
      this.navigateToIndex(this.activeIndex() - 1);
    }
  }

  showNext(): void {
    if (this.hasNext()) {
      this.navigateToIndex(this.activeIndex() + 1);
    }
  }

  navigateByKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.showPrevious();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.showNext();
    }
  }

  alignCarouselToActiveIndex(): void {
    const container = this.carouselContainer().nativeElement;
    this.scrollingToIndex = null;
    container.scrollLeft = this.activeIndex() * container.clientWidth;
  }

  clearProgrammaticScroll(): void {
    this.scrollingToIndex = null;
  }

  syncActiveIndexFromScroll(): void {
    const container = this.carouselContainer().nativeElement;
    const calculatedIndex = Math.round(
      container.scrollLeft / container.clientWidth,
    );
    const clampedIndex = Math.max(
      0,
      Math.min(this.totalSlides() - 1, calculatedIndex),
    );

    if (this.scrollingToIndex !== null) {
      if (clampedIndex === this.scrollingToIndex) {
        this.scrollingToIndex = null;
      }
      return;
    }

    if (clampedIndex !== this.activeIndex()) {
      this.pauseVideos();
      this.activeIndex.set(clampedIndex);
      this.preloadWindow(
        this.displayedMediaItemIds(),
        Math.min(clampedIndex, this.displayedMediaItemIds().length - 1),
      );
    }
  }

  private navigateToIndex(targetIndex: number): void {
    this.pauseVideos();
    this.activeIndex.set(targetIndex);
    this.preloadWindow(
      this.displayedMediaItemIds(),
      Math.min(targetIndex, this.displayedMediaItemIds().length - 1),
    );

    const container = this.carouselContainer().nativeElement;
    this.scrollingToIndex = targetIndex;
    container.scrollTo({
      left: targetIndex * container.clientWidth,
      behavior: 'smooth',
    });
  }

  private pauseVideos(): void {
    this.carouselContainer()
      .nativeElement.querySelectorAll('video')
      .forEach((video) => video.pause());
  }

  private preloadWindow(ids: string[], centerIndex: number): void {
    const start = Math.max(0, centerIndex - 1);
    const end = Math.min(ids.length - 1, centerIndex + 1);
    for (let i = start; i <= end; i++) {
      this.mediaViewerStore.loadDetails(ids[i]);
    }
  }
}

function toMediaDetails(
  mediaItem: MediaItem,
  gMediaItem: GPhotosMediaItem,
): MediaDetails {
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
