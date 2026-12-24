import { CommonModule } from '@angular/common';
import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of, Subject } from 'rxjs';

import { authState } from '../../../../../auth/store';
import {
  Result,
  toFailure,
  toPending,
  toSuccess,
} from '../../../../../shared/results/results';
import { Album } from '../../../../services/web-api/types/album';
import { ListAlbumsResponse } from '../../../../services/web-api/types/list-albums';
import { WebApiService } from '../../../../services/web-api/web-api.service';
import { FolderFilter } from '../../photos-filter.model';
import { FolderFilterPanelComponent } from '../folder-filter-panel.component';
import { FolderTreeStore } from '../folder-tree.store';

const ROOT_ALBUM: Album = {
  id: 'c1:root',
  albumName: '',
  numChildAlbums: 1,
  numMediaItems: 0,
};

const TRIPS_ALBUM: Album = {
  id: 'c1:trips',
  albumName: 'Trips',
  parentAlbumId: 'c1:root',
  numChildAlbums: 1,
  numMediaItems: 2,
};

const JAPAN_ALBUM: Album = {
  id: 'c1:japan',
  albumName: 'Japan',
  parentAlbumId: 'c1:trips',
  numChildAlbums: 0,
  numMediaItems: 10,
};

@Component({
  standalone: true,
  selector: 'app-folder-filter-panel-test-host',
  imports: [CommonModule, FolderFilterPanelComponent],
  template: `
    <app-folder-filter-panel
      [selectedFilter]="selectedFilter()"
      (applyFilter)="appliedFilter.set($event)"
      (clearFilter)="clearedCount.set(clearedCount() + 1)"
    />
    <div data-testid="applied-filter">{{ appliedFilter() | json }}</div>
    <div data-testid="cleared-count">{{ clearedCount() }}</div>
  `,
})
class FolderFilterPanelTestHostComponent {
  readonly selectedFilter = input<FolderFilter | undefined>();
  readonly appliedFilter = signal<FolderFilter | null>(null);
  readonly clearedCount = signal(0);
}

describe('FolderFilterPanelComponent', () => {
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  beforeEach(async () => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getAlbum',
      'listAlbums',
    ]);

    await TestBed.configureTestingModule({
      imports: [FolderFilterPanelTestHostComponent],
      providers: [
        FolderTreeStore,
        { provide: WebApiService, useValue: mockWebApiService },
        provideMockStore({
          selectors: [
            { selector: authState.selectAuthToken, value: 'mock-token' },
          ],
        }),
      ],
    }).compileComponents();
  });

  it('expands nested folders, selects a nested folder, applies, and clears via DOM', () => {
    mockWebApiService.getAlbum.and.returnValue(of(toSuccess(ROOT_ALBUM)));
    mockWebApiService.listAlbums.and.callFake((_token, req) => {
      if (req.parentAlbumId === 'c1:root') {
        return of(toSuccess({ albums: [TRIPS_ALBUM] }));
      }
      return of(toSuccess({ albums: [JAPAN_ALBUM] }));
    });

    const fixture = TestBed.createComponent(FolderFilterPanelTestHostComponent);
    fixture.detectChanges();

    const applyBtn = fixture.nativeElement.querySelector(
      '[data-testid="folder-filter-panel-apply"]',
    ) as HTMLButtonElement;
    expect(applyBtn.disabled).toBeTrue();

    // Expand root -> Trips appears
    (
      fixture.nativeElement.querySelector(
        '[data-testid="expand-folder-c1:root"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    // Expand Trips -> Japan appears
    (
      fixture.nativeElement.querySelector(
        '[data-testid="expand-folder-c1:trips"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    // Select Japan
    (
      fixture.nativeElement.querySelector(
        '[data-testid="select-folder-c1:japan"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    expect(applyBtn.disabled).toBeFalse();
    expect(fixture.nativeElement.textContent).toContain(
      'Selected: All Photos / Trips / Japan',
    );

    // Apply
    applyBtn.click();
    fixture.detectChanges();

    expect(
      JSON.parse(
        fixture.nativeElement.querySelector('[data-testid="applied-filter"]')
          .textContent,
      ),
    ).toEqual({
      albumId: 'c1:japan',
      albumName: 'Japan',
      path: 'All Photos / Trips / Japan',
    });

    // Selecting root uses 'All Photos' fallback name
    (
      fixture.nativeElement.querySelector(
        '[data-testid="select-folder-c1:root"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Selected: All Photos');

    // Clear
    (
      fixture.nativeElement.querySelector(
        '[data-testid="folder-filter-panel-clear"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="cleared-count"]')
        .textContent,
    ).toBe('1');
    expect(applyBtn.disabled).toBeTrue();
  });

  it('handles root loading/failure/retry and child failure/retry states via DOM', () => {
    const rootSubject = new Subject<Result<Album>>();
    mockWebApiService.getAlbum.and.returnValue(rootSubject.asObservable());

    const fixture = TestBed.createComponent(FolderFilterPanelTestHostComponent);
    fixture.detectChanges();

    rootSubject.next(toPending<Album>());
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Loading folders...');

    rootSubject.next(toFailure<Album>(new Error('root err')));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Failed to load folders.',
    );

    mockWebApiService.getAlbum.and.returnValue(of(toSuccess(ROOT_ALBUM)));
    (
      fixture.nativeElement.querySelector(
        '[data-testid="retry-root-folder-button"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    // Child failed + retry
    mockWebApiService.listAlbums.and.returnValue(
      of(toFailure<ListAlbumsResponse>(new Error('child err'))),
    );
    (
      fixture.nativeElement.querySelector(
        '[data-testid="expand-folder-c1:root"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Failed to load folders.',
    );

    mockWebApiService.listAlbums.and.returnValue(
      of(toSuccess({ albums: [TRIPS_ALBUM] })),
    );
    (
      fixture.nativeElement.querySelector(
        '[data-testid="retry-folder-c1:root"]',
      ) as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="select-folder-c1:trips"]',
      ),
    ).toBeTruthy();
  });
});
