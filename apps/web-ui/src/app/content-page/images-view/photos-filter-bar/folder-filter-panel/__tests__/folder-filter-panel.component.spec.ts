import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { authState } from '../../../../../auth/store';
import {
  toFailure,
  toPending,
  toSuccess,
} from '../../../../../shared/results/results';
import { Album } from '../../../../services/web-api/types/album';
import { ListAlbumsResponse } from '../../../../services/web-api/types/list-albums';
import { WebApiService } from '../../../../services/web-api/web-api.service';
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

describe('FolderFilterPanelComponent', () => {
  let mockWebApiService: jasmine.SpyObj<WebApiService>;

  beforeEach(async () => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getAlbum',
      'listAlbums',
    ]);

    await TestBed.configureTestingModule({
      imports: [FolderFilterPanelComponent],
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

  it('expands nested folders, selects a nested folder, applies, and clears', () => {
    mockWebApiService.getAlbum.and.returnValue(of(toSuccess(ROOT_ALBUM)));
    mockWebApiService.listAlbums.and.callFake((_token, req) => {
      if (req.parentAlbumId === 'c1:root') {
        return of(toSuccess({ albums: [TRIPS_ALBUM] }));
      }
      return of(toSuccess({ albums: [JAPAN_ALBUM] }));
    });

    const fixture = TestBed.createComponent(FolderFilterPanelComponent);
    const applySpy = spyOn(fixture.componentInstance.applyFilter, 'emit');
    const clearSpy = spyOn(fixture.componentInstance.clearFilter, 'emit');
    fixture.detectChanges();

    // Clicking Apply before selection does nothing
    fixture.componentInstance.onApply();
    expect(applySpy).not.toHaveBeenCalled();

    // Expand root -> Trips appears
    fixture.nativeElement
      .querySelector('[data-testid="expand-folder-c1:root"]')
      .click();
    fixture.detectChanges();

    // Expand Trips -> Japan appears
    fixture.nativeElement
      .querySelector('[data-testid="expand-folder-c1:trips"]')
      .click();
    fixture.detectChanges();

    // Select Japan
    fixture.nativeElement
      .querySelector('[data-testid="select-folder-c1:japan"]')
      .click();
    fixture.detectChanges();

    // Apply
    fixture.nativeElement
      .querySelector('[data-testid="folder-filter-panel-apply"]')
      .click();
    fixture.detectChanges();

    expect(applySpy).toHaveBeenCalledWith({
      albumId: 'c1:japan',
      albumName: 'Japan',
      path: 'All Photos / Trips / Japan',
    });

    // Selecting root uses 'All Photos' fallback name
    fixture.nativeElement
      .querySelector('[data-testid="select-folder-c1:root"]')
      .click();
    fixture.detectChanges();
    expect(fixture.componentInstance.draftSelection()?.albumName).toBe(
      'All Photos',
    );

    // Clear
    fixture.nativeElement
      .querySelector('[data-testid="folder-filter-panel-clear"]')
      .click();
    fixture.detectChanges();
    expect(clearSpy).toHaveBeenCalled();
  });

  it('handles root failure/retry and child loading/failure/retry states', () => {
    mockWebApiService.getAlbum.and.returnValue(of(toPending<Album>()));
    const fixture = TestBed.createComponent(FolderFilterPanelComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Loading folders...');

    mockWebApiService.getAlbum.and.returnValue(
      of(toFailure<Album>(new Error('root err'))),
    );
    fixture.componentInstance.onRetryRoot();
    fixture.detectChanges();

    // Force failure state via retry
    const store = TestBed.inject(FolderTreeStore);
    store.patchState({ rootAlbum: toFailure<Album>(new Error('root err')) });
    fixture.detectChanges();

    mockWebApiService.getAlbum.and.returnValue(of(toSuccess(ROOT_ALBUM)));
    fixture.nativeElement
      .querySelector('[data-testid="retry-root-folder-button"]')
      .click();
    fixture.detectChanges();

    // Child pending and failed + retry
    mockWebApiService.listAlbums.and.returnValue(
      of(toFailure<ListAlbumsResponse>(new Error('child err'))),
    );
    fixture.nativeElement
      .querySelector('[data-testid="expand-folder-c1:root"]')
      .click();
    fixture.detectChanges();

    mockWebApiService.listAlbums.and.returnValue(
      of(toSuccess({ albums: [TRIPS_ALBUM] })),
    );
    fixture.nativeElement
      .querySelector('[data-testid="retry-folder-c1:root"]')
      .click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="select-folder-c1:trips"]',
      ),
    ).toBeTruthy();
  });
});
