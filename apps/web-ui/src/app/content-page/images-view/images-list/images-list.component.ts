import { CommonModule } from '@angular/common';
import {
  AfterViewInit,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnDestroy,
  output,
  signal,
  ViewChild,
} from '@angular/core';
import { InfiniteScrollDirective } from 'ngx-infinite-scroll';
import { NgxMasonryComponent, NgxMasonryModule } from 'ngx-masonry';

import { RESIZE_OBSERVER_FACTORY_TOKEN } from '../../../app.tokens';
import { MediaViewerComponent } from '../../media-viewer/media-viewer.component';
import {
  ListMediaItemsLocationRange,
  ListMediaItemsSortBy,
} from '../../services/web-api/types/list-media-items';
import { MediaItemUrls } from '../../services/web-api/types/media-item';
import { ImageComponent } from './image/image.component';
import { ImagesListStore } from './images-list.store';

const DEFAULT_PAGE_SIZE = 50;

export interface Image {
  id: string;
  fileName: string;
  width: number;
  height: number;
  urls?: MediaItemUrls;
}

@Component({
  standalone: true,
  selector: 'app-content-images-list',
  imports: [
    CommonModule,
    NgxMasonryModule,
    InfiniteScrollDirective,
    ImageComponent,
    MediaViewerComponent,
  ],
  templateUrl: './images-list.component.html',
  styleUrl: './images-list.component.scss',
  providers: [ImagesListStore],
})
export class ImagesListComponent implements AfterViewInit, OnDestroy {
  readonly albumId = input<string>();
  readonly includeSubAlbums = input<boolean>();
  readonly earliestDateTaken = input<Date>();
  readonly latestDateTaken = input<Date>();
  readonly locationRange = input<ListMediaItemsLocationRange>();
  readonly hasActiveFilters = input<boolean>(false);
  readonly sortBy = input.required<ListMediaItemsSortBy>();
  readonly clearFilters = output<void>();

  private readonly resizeObserverFactory = inject(
    RESIZE_OBSERVER_FACTORY_TOKEN,
  );
  private readonly componentStore = inject(ImagesListStore);

  @ViewChild(NgxMasonryComponent) ngxMasonryComponent?: NgxMasonryComponent;
  @ViewChild('masonryContainer') masonryContainer?: ElementRef;

  private observer?: ResizeObserver;
  private readonly gutterSizePx = 10;
  private readonly numColumns = signal(3);
  private readonly columnWidth = signal(200);

  readonly isLoading = this.componentStore.isLoading;
  readonly isLoadingMore = this.componentStore.isLoadingMore;
  readonly hasLoaded = this.componentStore.hasLoaded;
  readonly hasMore = this.componentStore.hasMore;
  readonly error = this.componentStore.error;
  readonly selectedMediaItemId = signal<string | null>(null);

  readonly masonryOptions = computed(() => {
    return {
      itemSelector: '.masonry-item',
      percentPosition: true,
      gutter: this.gutterSizePx,
    };
  });

  constructor() {
    effect(() => {
      this.componentStore.loadInitialPage({
        albumId: this.albumId(),
        includeSubAlbums: this.includeSubAlbums(),
        earliestDateTaken: this.earliestDateTaken(),
        latestDateTaken: this.latestDateTaken(),
        locationRange: this.locationRange(),
        sortBy: this.sortBy(),
        pageSize: DEFAULT_PAGE_SIZE,
      });
    });

    effect(() => {
      this.images();
      this.ngxMasonryComponent?.reloadItems();
      this.ngxMasonryComponent?.layout();
    });
  }

  readonly mediaItemIds = computed(() =>
    this.componentStore.mediaItems().map((mediaItem) => mediaItem.id),
  );

  readonly images = computed(() => {
    return this.componentStore.mediaItems().map((mediaItem) => ({
      id: mediaItem.id,
      fileName: mediaItem.fileName,
      width: this.columnWidth(),
      height: (mediaItem.height / mediaItem.width) * this.columnWidth(),
      urls: mediaItem.urls,
    }));
  });

  ngAfterViewInit() {
    this.observer = this.resizeObserverFactory.build((entries) => {
      entries.forEach((entry) => {
        const componentWidth = entry.contentRect.width;
        const numColumns = determineNumColumns(componentWidth);

        const availableSpace =
          componentWidth - (numColumns - 1) * this.gutterSizePx;
        const newColumnWidth = Math.floor(availableSpace / numColumns);

        this.columnWidth.set(newColumnWidth);
        this.numColumns.set(numColumns);

        this.ngxMasonryComponent?.reloadItems();
        this.ngxMasonryComponent?.layout();
      });
    });

    // Start observing the target element
    if (this.masonryContainer) {
      this.observer.observe(this.masonryContainer.nativeElement);
    }
  }

  openMediaViewer(mediaItemId: string) {
    this.selectedMediaItemId.set(mediaItemId);
  }

  closeMediaViewer() {
    this.selectedMediaItemId.set(null);
  }

  loadMoreMediaItems() {
    this.componentStore.loadMoreMediaItems();
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
  }
}

function determineNumColumns(componentWidth: number): number {
  if (componentWidth < 400) {
    return 2;
  }

  if (componentWidth < 1000) {
    return 3;
  }

  if (componentWidth < 1400) {
    return 4;
  }

  return 5;
}
