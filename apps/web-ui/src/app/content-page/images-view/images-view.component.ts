import { CommonModule } from '@angular/common';
import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  OnInit,
  signal,
  ViewChild,
  WritableSignal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import {
  ListMediaItemsSortBy,
  ListMediaItemsSortByFields,
  ListMediaItemsSortDirection,
} from '../services/web-api/types/list-media-items';
import { ImagesListComponent } from './images-list/images-list.component';
import { ImagesMapComponent } from './images-map/images-map.component';
import { ImagesSortDropdownComponent } from './images-sort-dropdown/images-sort-dropdown.component';
import {
  ImagesViewDropdownComponent,
  ImagesViewOptions,
} from './images-view-dropdown/images-view-dropdown.component';
import {
  hasActiveFilters,
  PhotosApiFilterParams,
  PhotosFilterState,
  toApiFilterParams,
} from './photos-filter-bar/photos-filter.model';
import { PhotosFilterBarComponent } from './photos-filter-bar/photos-filter-bar.component';
import {
  deserializeFiltersFromQueryParams,
  serializeFiltersToQueryParams,
} from './photos-filter-bar/photos-filter-url.serializer';

@Component({
  standalone: true,
  selector: 'app-content-images-view',
  imports: [
    CommonModule,
    ImagesListComponent,
    ImagesMapComponent,
    ImagesSortDropdownComponent,
    ImagesViewDropdownComponent,
    PhotosFilterBarComponent,
  ],
  templateUrl: './images-view.component.html',
})
export class ImagesViewComponent implements OnInit {
  readonly albumId = input<string>();
  readonly ImagesViewOptions = ImagesViewOptions;

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  @ViewChild('mapView', { read: ElementRef }) mapView?: ElementRef;

  readonly imagesSortBy: WritableSignal<ListMediaItemsSortBy> = signal({
    field: ListMediaItemsSortByFields.DATE_TAKEN,
    direction: ListMediaItemsSortDirection.ASCENDING,
  });

  readonly imagesViewOption: WritableSignal<ImagesViewOptions> = signal(
    ImagesViewOptions.LIST,
  );

  readonly filters: WritableSignal<PhotosFilterState> = signal({});

  readonly isAllPhotosTab = computed(() => !this.albumId());

  readonly anyFilterActive = computed(
    () => this.isAllPhotosTab() && hasActiveFilters(this.filters()),
  );

  readonly effectiveApiFilters = computed<PhotosApiFilterParams>(() => {
    const fixedAlbumId = this.albumId();
    if (fixedAlbumId) {
      return { albumId: fixedAlbumId };
    }
    return toApiFilterParams(this.filters());
  });

  constructor() {
    // Scroll to the map when the option is selected to map
    effect(() => {
      if (this.imagesViewOption() === ImagesViewOptions.MAP) {
        setTimeout(() => {
          this.mapView?.nativeElement.scrollIntoView({ behavior: 'smooth' });
        }, 0);
      }
    });
  }

  ngOnInit(): void {
    if (this.isAllPhotosTab()) {
      const initialFilters = deserializeFiltersFromQueryParams(
        this.route.snapshot.queryParams,
      );
      this.filters.set(initialFilters);
    }
  }

  onFiltersChange(nextFilters: PhotosFilterState): void {
    this.filters.set(nextFilters);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: serializeFiltersToQueryParams(nextFilters),
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  onClearFilters(): void {
    this.onFiltersChange({});
  }
}
