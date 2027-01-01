import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';

import { MAPBOX_FACTORY_TOKEN } from '../../../../../app.tokens';
import { authState } from '../../../../../auth/store';
import { MockMapboxFactory } from '../../../../../shared/mapbox-factory/__mocks__/MockMapboxFactory';
import { toSuccess } from '../../../../../shared/results/results';
import { MediaViewerRequest } from '../../../../media-viewer/media-viewer.request';
import { Heatmap } from '../../../../services/web-api/types/heatmap';
import { MediaItem } from '../../../../services/web-api/types/media-item';
import { StorageMediaItemDetails } from '../../../../services/web-api/types/storage-media-item';
import { WebApiService } from '../../../../services/web-api/web-api.service';
import { dialogsState } from '../../../../store/dialogs';
import { openDialog } from '../../../../store/dialogs/dialogs.actions';
import { ImageMapMarkerComponent } from '../image-map-marker/image-map-marker.component';
import {
  ImagesMapViewerComponent,
  MAX_TILE_ZOOM,
  MOVE_END_DEBOUNCE_MS,
  TileId,
} from '../images-map-viewer.component';

const HEATMAP: Heatmap = {
  points: [
    {
      count: 1,
      latitude: -79,
      longitude: 80,
      sampledMediaItemId: 'client1:photos1',
    },
    {
      count: 3,
      latitude: -79,
      longitude: 80.1,
      sampledMediaItemId: 'client1:photos2',
    },
  ],
};

const MEDIA_ITEM_1: MediaItem = {
  id: 'client1:photos1',
  fileName: 'cat.png',
  hashCode: '',
  gPhotosMediaItemId: 'gPhotosClient1:gPhotosMediaItem1',
  width: 200,
  height: 300,
  location: {
    latitude: -79,
    longitude: 80,
  },
  dateTaken: new Date('2024-05-27T13:17:46.000Z'),
  mimeType: 'image/png',
};

const MEDIA_ITEM_2: MediaItem = {
  id: 'client1:photos2',
  fileName: 'dog.png',
  hashCode: '',
  gPhotosMediaItemId: 'gPhotosClient1:gPhotosMediaItem2',
  width: 200,
  height: 300,
  location: {
    latitude: -79,
    longitude: 80.1,
  },
  dateTaken: new Date('2024-05-27T13:17:46.000Z'),
  mimeType: 'image/png',
};

const STORAGE_MEDIA_ITEM: StorageMediaItemDetails = {
  thumbnailUrl: 'http://www.google.com/photos/1',
  fullUrl: 'http://www.google.com/photos/1=w4032-h3024',
  downloadUrl: 'http://www.google.com/photos/1=d',
  mimeType: 'image/png',
  width: 4032,
  height: 3024,
};

describe('ImagesMapViewerComponent', () => {
  let store: MockStore;
  let mockWebApiService: jasmine.SpyObj<WebApiService>;
  let mockMapboxFactory: MockMapboxFactory<ImageMapMarkerComponent>;

  beforeEach(async () => {
    mockWebApiService = jasmine.createSpyObj('WebApiService', [
      'getHeatmap',
      'getMediaItem',
      'getStorageMediaItem',
    ]);
    mockMapboxFactory = new MockMapboxFactory();

    await TestBed.configureTestingModule({
      imports: [ImagesMapViewerComponent],
      providers: [
        provideNoopAnimations(),
        provideMockStore({
          initialState: {
            [dialogsState.FEATURE_KEY]: dialogsState.initialState,
          },
          selectors: [
            { selector: authState.selectAuthToken, value: 'mockAccessToken' },
            { selector: authState.selectMapboxApiToken, value: 'mockApiToken' },
          ],
        }),
        {
          provide: WebApiService,
          useValue: mockWebApiService,
        },
        {
          provide: MAPBOX_FACTORY_TOKEN,
          useValue: mockMapboxFactory,
        },
      ],
    }).compileComponents();

    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');

    mockWebApiService.getHeatmap.and.returnValue(of(toSuccess(HEATMAP)));
    mockWebApiService.getMediaItem.and.callFake(
      (_accessToken: string, mediaItemId: string) => {
        return mediaItemId === 'photos1'
          ? of(toSuccess(MEDIA_ITEM_1))
          : of(toSuccess(MEDIA_ITEM_2));
      },
    );
    mockWebApiService.getStorageMediaItem.and.returnValue(
      of(toSuccess(STORAGE_MEDIA_ITEM)),
    );
  });

  it('should add heat map and map markers when map loads and map markers is in the viewport', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // It should set the correct style
    expect(mapInstances[0].setStyle).toHaveBeenCalledWith(
      'mapbox://styles/mapbox/streets-v12',
    );

    // It should build the heat map, high-zoom point layer, and tile map
    expect(mapInstances[0].addSource).toHaveBeenCalledTimes(2);
    expect(mapInstances[0].addLayer).toHaveBeenCalledTimes(4);

    // It should show two markers
    const markers = mockMapboxFactory.getVisibleMarkerInstances();
    expect(markers.length).toEqual(2);
    expect(markers[0].getComponentInstance()?.instance.badgeCount()).toEqual(1);
    expect(markers[1].getComponentInstance()?.instance.badgeCount()).toEqual(3);
  }));

  it('should re-render the map when isDarkMode changes', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.componentRef.setInput('isDarkMode', false);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Change the mode to dark mode
    fixture.componentRef.setInput('isDarkMode', true);
    fixture.detectChanges();
    tick();
    mapInstances[0].triggerOnceEvents('styledata');
    fixture.detectChanges();
    tick();

    // It should set the style to a new style
    expect(mapInstances[0].setStyle).toHaveBeenCalledWith(
      'mapbox://styles/mapbox/dark-v11',
    );

    // It should only call addLayer() and addSource() for heat map and tiles once
    expect(mapInstances[0].addSource).toHaveBeenCalledTimes(2);
    expect(mapInstances[0].addLayer).toHaveBeenCalledTimes(4);

    // It should show two markers
    const markers = mockMapboxFactory.getVisibleMarkerInstances();
    expect(markers.length).toEqual(2);
    expect(markers[0].getComponentInstance()?.instance.badgeCount()).toEqual(1);
    expect(markers[1].getComponentInstance()?.instance.badgeCount()).toEqual(3);
  }));

  it('should output visibleTilesChanged when map pans', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Listen to visibleTilesChanged events
    let newTilesEmitted1 = false;
    fixture.componentInstance.visibleTilesChanged.subscribe(() => {
      newTilesEmitted1 = true;
    });

    // Move map to the right
    mapInstances[0].setBounds(-70, 95, -80, 75);
    mapInstances[0].triggerOnEvent('moveend');
    fixture.detectChanges();
    tick(MOVE_END_DEBOUNCE_MS);

    // Expect the visibleTilesChanged to be emitted
    expect(newTilesEmitted1).toBeTrue();
  }));

  it('should debounce rapid moveend events before emitting visibleTilesChanged', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    const mapInstance = mockMapboxFactory.getMapInstances()[0];
    mapInstance.setBounds(-70, 90, -80, 70);
    mapInstance.triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    const emitted: TileId[][] = [];
    fixture.componentInstance.visibleTilesChanged.subscribe((tiles) =>
      emitted.push(tiles),
    );

    mapInstance.setBounds(-70, 92, -80, 72);
    mapInstance.triggerOnEvent('moveend');
    tick(MOVE_END_DEBOUNCE_MS / 2);
    expect(emitted.length).toEqual(0);

    mapInstance.setBounds(-70, 95, -80, 75);
    mapInstance.triggerOnEvent('moveend');
    tick(MOVE_END_DEBOUNCE_MS);

    expect(emitted.length).toEqual(1);
  }));

  it('should cap tile zoom at MAX_TILE_ZOOM when zooming past it', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    const emitted: TileId[][] = [];
    fixture.componentInstance.visibleTilesChanged.subscribe((tiles) =>
      emitted.push(tiles),
    );

    const mapInstance = mockMapboxFactory.getMapInstances()[0];
    mapInstance.setZoom(18);
    mapInstance.setBounds(37.78, -122.41, 37.775, -122.42);
    mapInstance.triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    expect(emitted.length).toEqual(1);
    expect(emitted[0].length).toBeGreaterThan(0);
    expect(emitted[0].every((tile) => tile.z === MAX_TILE_ZOOM)).toBeTrue();
  }));

  it('should destroy old marker component refs when markers are updated', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    const mapInstance = mockMapboxFactory.getMapInstances()[0];
    mapInstance.setBounds(-70, 90, -80, 70);
    mapInstance.triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    const initialMarkers = mockMapboxFactory.getVisibleMarkerInstances();
    expect(initialMarkers.length).toEqual(2);
    const destroySpies = initialMarkers.map((marker) =>
      spyOn(marker.getComponentInstance(), 'destroy').and.callThrough(),
    );

    // Updating showMarkers destroys previous marker components
    fixture.componentRef.setInput('showMarkers', false);
    fixture.detectChanges();
    tick();

    destroySpies.forEach((destroySpy) => {
      expect(destroySpy).toHaveBeenCalledTimes(1);
    });
  }));

  it('should open the image viewer when user clicks on an individual map marker', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Check there is only one cluster marker
    const markers = mockMapboxFactory.getVisibleMarkerInstances();
    expect(markers.length).toEqual(2);

    // Click on one of the markers
    const mouseEvent = new MouseEvent('click');
    markers[0].getComponentInstance()?.instance.markerClick.emit(mouseEvent);
    fixture.detectChanges();
    tick();

    // Expect the media viewer to be dispatched
    expect(store.dispatch).toHaveBeenCalledWith(
      openDialog({
        request: new MediaViewerRequest(MEDIA_ITEM_1.id),
      }),
    );
  }));

  it('should cluster heat maps together when they are closeby', fakeAsync(() => {
    const heatmap: Heatmap = {
      points: [
        {
          count: 1,
          latitude: -79,
          longitude: 80,
          sampledMediaItemId: 'client1:photos1',
        },
        {
          count: 3,
          latitude: -79,
          longitude: 80,
          sampledMediaItemId: 'client1:photos2',
        },
      ],
    };
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', heatmap);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Check there is only one cluster marker
    const markers = mockMapboxFactory.getVisibleMarkerInstances();
    expect(markers.length).toEqual(1);

    // Expect the counts to be summed together
    expect(markers[0].getComponentInstance()?.instance.badgeCount()).toEqual(4);
  }));

  it('should zoom into the map when user clicks on a cluster of images', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Check there is only one cluster marker
    const markers = mockMapboxFactory.getVisibleMarkerInstances();
    expect(markers.length).toEqual(2);

    // Click on the marker
    const mouseEvent = new MouseEvent('click');
    markers[1].getComponentInstance()?.instance.markerClick.emit(mouseEvent);
    fixture.detectChanges();
    tick();

    // Expect the map to zoom in
    expect(mapInstances[0].easeTo).toHaveBeenCalled();
  }));

  it('should not create map markers when map has not loaded yet but user has moved the map', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    // Move the map without the map loading yet
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('moveend');
    fixture.detectChanges();
    tick(MOVE_END_DEBOUNCE_MS);

    // Expect no map markers to be created
    expect(mockMapboxFactory.getMarkerInstances().length).toEqual(0);
  }));

  it('should emit empty list in visibleTilesChanged when map has no bounds yet', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    // Listen to visibleTilesChanged events
    const newTilesEmitted: TileId[][] = [];
    fixture.componentInstance.visibleTilesChanged.subscribe((newTiles) =>
      newTilesEmitted.push(newTiles),
    );

    // Move the map without bounds
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Expect newTilesEmitted to emit empty list
    expect(newTilesEmitted).toEqual([[]]);
  }));

  it('should hide markers when the showMarkers input has changed to false', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.componentRef.setInput('showMarkers', true);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Change showMarkers to false
    fixture.componentRef.setInput('showMarkers', false);
    fixture.detectChanges();
    tick();

    // It should show no markers
    const markers = mockMapboxFactory.getVisibleMarkerInstances();
    expect(markers.length).toEqual(0);
  }));

  it('should show markers when the showMarkers input has changed to true', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.componentRef.setInput('showMarkers', false);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Change showMarkers to true
    fixture.componentRef.setInput('showMarkers', true);
    fixture.detectChanges();
    tick();

    // It should show two markers
    const markers = mockMapboxFactory.getVisibleMarkerInstances();
    expect(markers.length).toEqual(2);
  }));

  it('should hide the heat map when showHeatmap is set to false', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.componentRef.setInput('showHeatmap', true);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Change showMarkers to true
    fixture.componentRef.setInput('showHeatmap', false);
    fixture.detectChanges();
    tick();

    // It should hide both heatmap and high-zoom density point layers
    expect(
      mockMapboxFactory.getMapInstances()[0].setLayoutProperty,
    ).toHaveBeenCalledWith('heatmap-layer', 'visibility', 'none');
    expect(
      mockMapboxFactory.getMapInstances()[0].setLayoutProperty,
    ).toHaveBeenCalledWith('heatmap-points-layer', 'visibility', 'none');
  }));

  it('should show the heat map when showHeatmap is set to true', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.componentRef.setInput('showHeatmap', false);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Change showHeatmap to true
    fixture.componentRef.setInput('showHeatmap', true);
    fixture.detectChanges();
    tick();

    // It should show both heatmap and high-zoom density point layers
    expect(
      mockMapboxFactory.getMapInstances()[0].setLayoutProperty,
    ).toHaveBeenCalledWith('heatmap-layer', 'visibility', 'visible');
    expect(
      mockMapboxFactory.getMapInstances()[0].setLayoutProperty,
    ).toHaveBeenCalledWith('heatmap-points-layer', 'visibility', 'visible');
  }));

  it('should insert heatmap and density point layers below the first symbol label layer', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    const mapInstance = mockMapboxFactory.getMapInstances()[0];
    mapInstance.setStyleSpec({
      version: 8,
      sources: {},
      layers: [
        { id: 'water', type: 'fill', source: 'composite' },
        { id: 'settlement-label', type: 'symbol', source: 'composite' },
      ],
    });
    mapInstance.setBounds(-70, 90, -80, 70);
    mapInstance.triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    expect(mapInstance.addLayer).toHaveBeenCalledWith(
      jasmine.objectContaining({
        id: 'heatmap-layer',
        type: 'heatmap',
        maxzoom: 16,
      }),
      'settlement-label',
    );
    expect(mapInstance.addLayer).toHaveBeenCalledWith(
      jasmine.objectContaining({
        id: 'heatmap-points-layer',
        type: 'circle',
        minzoom: 12,
      }),
      'settlement-label',
    );
  }));

  it('should add heatmap layers without beforeId when map style is unavailable', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    const mapInstance = mockMapboxFactory.getMapInstances()[0];
    mapInstance.setStyleSpec(undefined);
    mapInstance.setBounds(-70, 90, -80, 70);
    mapInstance.triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    expect(mapInstance.addLayer).toHaveBeenCalledWith(
      jasmine.objectContaining({ id: 'heatmap-layer' }),
      undefined,
    );
    expect(mapInstance.addLayer).toHaveBeenCalledWith(
      jasmine.objectContaining({ id: 'heatmap-points-layer' }),
      undefined,
    );
  }));

  it('should hide the tiles map when showTiles is set to false', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.componentRef.setInput('showTiles', true);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Change showTiles to true
    fixture.componentRef.setInput('showTiles', false);
    fixture.detectChanges();
    tick();

    // It should hide the two tile layers
    expect(
      mockMapboxFactory.getMapInstances()[0].setLayoutProperty,
    ).toHaveBeenCalledWith('tile-grid-fill', 'visibility', 'none');
    expect(
      mockMapboxFactory.getMapInstances()[0].setLayoutProperty,
    ).toHaveBeenCalledWith('tile-grid-outline', 'visibility', 'none');
  }));

  it('should hide the tiles map when showTiles is set to true', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.componentRef.setInput('showTiles', false);
    fixture.detectChanges();
    tick();

    // Load the map
    const mapInstances = mockMapboxFactory.getMapInstances();
    expect(mapInstances.length).toEqual(1);
    mapInstances[0].setBounds(-70, 90, -80, 70);
    mapInstances[0].triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Change showTiles to true
    fixture.componentRef.setInput('showTiles', true);
    fixture.detectChanges();
    tick();

    // It should show the two tile layers
    expect(
      mockMapboxFactory.getMapInstances()[0].setLayoutProperty,
    ).toHaveBeenCalledWith('tile-grid-fill', 'visibility', 'visible');
    expect(
      mockMapboxFactory.getMapInstances()[0].setLayoutProperty,
    ).toHaveBeenCalledWith('tile-grid-outline', 'visibility', 'visible');
  }));

  it('should draw, update, and hide region circle when locationRange changes', fakeAsync(() => {
    const fixture = TestBed.createComponent(ImagesMapViewerComponent);
    fixture.componentRef.setInput('heatmap', HEATMAP);
    fixture.detectChanges();
    tick();

    const mapInstance = mockMapboxFactory.getMapInstances()[0];
    mapInstance.setBounds(-70, 90, -80, 70);
    mapInstance.triggerOnEvent('load');
    fixture.detectChanges();
    tick();

    // Set locationRange -> creates source/layers and eases camera
    fixture.componentRef.setInput('locationRange', {
      latitude: 37.7749,
      longitude: -122.4194,
      range: 5000,
    });
    fixture.detectChanges();
    tick();

    expect(mapInstance.addSource).toHaveBeenCalledWith(
      'region-filter',
      jasmine.any(Object),
    );
    expect(mapInstance.setLayoutProperty).toHaveBeenCalledWith(
      'region-filter-fill',
      'visibility',
      'visible',
    );
    expect(mapInstance.easeTo).toHaveBeenCalledWith(
      jasmine.objectContaining({
        center: [-122.4194, 37.7749],
      }),
    );

    // Update locationRange -> updates existing source data
    fixture.componentRef.setInput('locationRange', {
      latitude: 35.6895,
      longitude: 139.6917,
      range: 10000,
    });
    fixture.detectChanges();
    tick();
    expect(mapInstance.getSource).toHaveBeenCalledWith('region-filter');

    // Clear locationRange -> hides layers
    fixture.componentRef.setInput('locationRange', undefined);
    fixture.detectChanges();
    tick();
    expect(mapInstance.setLayoutProperty).toHaveBeenCalledWith(
      'region-filter-fill',
      'visibility',
      'none',
    );
    expect(mapInstance.setLayoutProperty).toHaveBeenCalledWith(
      'region-filter-outline',
      'visibility',
      'none',
    );
  }));
});
