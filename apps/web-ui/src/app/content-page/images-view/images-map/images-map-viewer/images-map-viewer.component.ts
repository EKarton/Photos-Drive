import {
  Component,
  ElementRef,
  inject,
  input,
  OnDestroy,
  OnInit,
  output,
  signal,
  ViewChild,
  ViewContainerRef,
} from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import * as tilebelt from '@mapbox/tilebelt';
import { Store } from '@ngrx/store';
import range from 'lodash/range';
import * as mapboxgl from 'mapbox-gl';
import { debounceTime, Subject, Subscription } from 'rxjs';
import Supercluster, { PointFeature } from 'supercluster';

import { MAPBOX_FACTORY_TOKEN } from '../../../../app.tokens';
import { authState } from '../../../../auth/store';
import { MapboxMarker } from '../../../../shared/mapbox-factory/MapboxFactory';
import { MediaViewerComponent } from '../../../media-viewer/media-viewer.component';
import { Heatmap } from '../../../services/web-api/types/heatmap';
import { ListMediaItemsLocationRange } from '../../../services/web-api/types/list-media-items';
import { ImageMapMarkerComponent } from './image-map-marker/image-map-marker.component';

interface MapPointProperties {
  sampledMediaItemId: string;
  count: number;
}

interface MapClusterProperties {
  count: number;
}

export interface TileId {
  x: number;
  y: number;
  z: number;
}

const HEATMAP_SOURCE_ID = 'media-heatmap';
const HEATMAP_LAYER_ID = 'heatmap-layer';
const HEATMAP_POINTS_LAYER_ID = 'heatmap-points-layer';

const TILES_SOURCE_ID = 'tile-grid';
const TILES_FILL_LAYER_ID = 'tile-grid-fill';
const TILES_OUTLINE_LAYER_ID = 'tile-grid-outline';

const REGION_SOURCE_ID = 'region-filter';
const REGION_FILL_LAYER_ID = 'region-filter-fill';
const REGION_OUTLINE_LAYER_ID = 'region-filter-outline';

const EARTH_RADIUS_METERS = 6378137;

export const MAX_TILE_ZOOM = 14;
export const MOVE_END_DEBOUNCE_MS = 150;

@Component({
  selector: 'app-images-map-viewer',
  imports: [MediaViewerComponent],
  templateUrl: './images-map-viewer.component.html',
  styleUrls: ['./images-map-viewer.component.scss'],
  standalone: true,
})
export class ImagesMapViewerComponent implements OnInit, OnDestroy {
  readonly heatmap = input.required<Heatmap>();
  readonly isDarkMode = input<boolean>(false);
  readonly showMarkers = input<boolean>(true);
  readonly showHeatmap = input<boolean>(true);
  readonly showTiles = input<boolean>(true);
  readonly locationRange = input<ListMediaItemsLocationRange | undefined>();

  readonly visibleTilesChanged = output<TileId[]>();
  readonly selectedMediaItemId = signal<string | null>(null);

  private readonly heatmap$ = toObservable(this.heatmap);
  private readonly isDarkMode$ = toObservable(this.isDarkMode);
  private readonly showMarkers$ = toObservable(this.showMarkers);
  private readonly showHeatmap$ = toObservable(this.showHeatmap);
  private readonly showTiles$ = toObservable(this.showTiles);
  private readonly locationRange$ = toObservable(this.locationRange);

  private readonly subscriptions = new Subscription();
  private markerSubscriptions = new Subscription();
  private readonly moveEnd$ = new Subject<void>();

  @ViewChild('mapContainer', { static: true }) mapContainer!: ElementRef;
  private readonly viewContainerRef = inject(ViewContainerRef);
  private readonly store = inject(Store);
  private readonly mapboxFactory = inject(MAPBOX_FACTORY_TOKEN);
  private readonly mapboxApiToken = this.store.selectSignal(
    authState.selectMapboxApiToken,
  );

  private map!: mapboxgl.Map;
  private heatmapGeoJson!: GeoJSON.GeoJSON;
  private supercluster!: Supercluster<MapPointProperties, MapClusterProperties>;
  private imageMarkers: MapboxMarker<ImageMapMarkerComponent>[] = [];
  private tilesGeoJson!: GeoJSON.GeoJSON;

  ngOnInit() {
    this.map = this.mapboxFactory.buildMap({
      accessToken: this.mapboxApiToken(),
      container: this.mapContainer.nativeElement,
      style: getTheme(this.isDarkMode()),
      maxZoom: 22,
    });

    // Set the map layers whenever it has finished loading
    this.map.on('load', () => {
      this.prepareTileLayer();
      this.updateTileGridLayer(this.showTiles());
      this.prepareHeatmapLayer();
      this.updateHeatmapLayer(this.showHeatmap());
      this.prepareSupercluster();
      this.updateImageMarkers(this.showMarkers());
      this.emitVisibleTiles();

      this.subscriptions.add(
        this.isDarkMode$.subscribe((isDarkMode) => {
          this.map.setStyle(getTheme(isDarkMode));

          // Update the map when style changes
          this.map.once('styledata', () => {
            this.updateTileGridLayer(this.showTiles());
            this.updateHeatmapLayer(this.showHeatmap());
            this.updateRegionFilterLayer(this.locationRange());
            this.updateImageMarkers(this.showMarkers());
          });
        }),
      );

      this.subscriptions.add(
        this.heatmap$.subscribe(() => {
          this.prepareHeatmapLayer();
          this.updateHeatmapLayer(this.showHeatmap());
          this.prepareSupercluster();
          this.updateImageMarkers(this.showMarkers());
        }),
      );

      this.subscriptions.add(
        this.showMarkers$.subscribe((showMarkers) => {
          this.updateImageMarkers(showMarkers);
        }),
      );

      this.subscriptions.add(
        this.showHeatmap$.subscribe((showHeatmap) => {
          this.updateHeatmapLayer(showHeatmap);
        }),
      );

      this.subscriptions.add(
        this.showTiles$.subscribe((showTiles) => {
          this.updateTileGridLayer(showTiles);
        }),
      );

      this.subscriptions.add(
        this.locationRange$.subscribe((locationRange) => {
          this.updateRegionFilterLayer(locationRange);
          if (locationRange) {
            this.map.easeTo({
              center: [locationRange.longitude, locationRange.latitude],
              zoom: radiusMetersToZoom(locationRange.range),
            });
          }
        }),
      );
    });

    this.subscriptions.add(
      this.moveEnd$.pipe(debounceTime(MOVE_END_DEBOUNCE_MS)).subscribe(() => {
        this.prepareTileLayer();
        this.updateTileGridLayer(this.showTiles());
        this.updateImageMarkers(this.showMarkers());
        this.emitVisibleTiles();
      }),
    );

    // Update the map whenever the map has moved
    this.map.on('moveend', () => {
      this.moveEnd$.next();
    });
  }

  private prepareTileLayer() {
    this.tilesGeoJson = {
      type: 'FeatureCollection',
      features: this.getVisibleTiles().map((tile) => ({
        type: 'Feature',
        geometry: tilebelt.tileToGeoJSON([tile.x, tile.y, tile.z]),
        properties: {},
      })),
    };
  }

  private updateTileGridLayer(showTiles: boolean) {
    if (!this.map.getSource(TILES_SOURCE_ID)) {
      this.map.addSource(TILES_SOURCE_ID, {
        type: 'geojson',
        data: this.tilesGeoJson,
      });

      // Fill layer for tile background
      this.map.addLayer({
        id: TILES_FILL_LAYER_ID,
        type: 'fill',
        source: TILES_SOURCE_ID,
        paint: {
          'fill-color': ['rgba', 255, 255, 255, 0.1], // white, 10% opacity
          'fill-outline-color': '#000000',
        },
      });

      // Line layer for tile outlines
      this.map.addLayer({
        id: TILES_OUTLINE_LAYER_ID,
        type: 'line',
        source: TILES_SOURCE_ID,
        paint: {
          'line-color': '#ff0000',
          'line-width': 2,
        },
      });
    } else {
      // Update source data if it already exists
      (this.map.getSource(TILES_SOURCE_ID) as mapboxgl.GeoJSONSource).setData(
        this.tilesGeoJson,
      );
    }

    if (
      this.map.getLayer(TILES_FILL_LAYER_ID) &&
      this.map.getLayer(TILES_OUTLINE_LAYER_ID)
    ) {
      this.map.setLayoutProperty(
        TILES_FILL_LAYER_ID,
        'visibility',
        showTiles ? 'visible' : 'none',
      );
      this.map.setLayoutProperty(
        TILES_OUTLINE_LAYER_ID,
        'visibility',
        showTiles ? 'visible' : 'none',
      );
    }
  }

  private getVisibleTiles(): TileId[] {
    const bounds = this.map.getBounds();
    if (!bounds) {
      return [];
    }

    const zoom = Math.min(
      MAX_TILE_ZOOM,
      Math.max(1, Math.floor(this.map.getZoom())),
    );

    const north = clampLat(bounds.getNorth());
    const south = clampLat(bounds.getSouth());
    const east = clampLng(bounds.getEast());
    const west = clampLng(bounds.getWest());

    const [xTop, yTop] = tilebelt.pointToTile(west, north, zoom);
    const [xBottom, yBottom] = tilebelt.pointToTile(east, south, zoom);

    const xValues = range(xTop, xBottom + 1);
    const yValues = range(yTop, yBottom + 1);

    const seenTiles = new Set<string>();
    const tiles = [];

    for (const x of xValues) {
      for (const y of yValues) {
        const key = `${x}/${y}/${zoom}`;

        if (!seenTiles.has(key)) {
          tiles.push({ x, y, z: zoom });
          seenTiles.add(key);
        }
      }
    }

    return tiles;
  }

  private prepareSupercluster() {
    const geojsonPoints: PointFeature<MapPointProperties>[] =
      this.heatmap().points.map((point) => {
        return {
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [point.longitude, point.latitude],
          },
          properties: {
            sampledMediaItemId: point.sampledMediaItemId,
            count: point.count,
          },
        };
      });

    this.supercluster = new Supercluster<
      MapPointProperties,
      MapClusterProperties
    >({
      radius: 60,
      maxZoom: this.map.getMaxZoom() - 1,
      map: (props) => {
        return {
          count: props.count,
        };
      },
      reduce: (accumulated, props) => {
        accumulated.count += props.count;
      },
    });
    this.supercluster.load(geojsonPoints);
  }

  private clearImageMarkers() {
    this.markerSubscriptions.unsubscribe();
    this.markerSubscriptions = new Subscription();
    this.imageMarkers.forEach((marker) => {
      marker.remove();
      marker.getComponentInstance().destroy();
    });
    this.imageMarkers = [];
  }

  private updateImageMarkers(showMarkers: boolean) {
    // Remove old markers
    this.clearImageMarkers();

    // Get clusters for current viewport and zoom
    const bounds = this.map.getBounds();
    if (!showMarkers || !bounds || !this.supercluster) {
      return;
    }

    const bbox: GeoJSON.BBox = [
      bounds.getWest(),
      bounds.getSouth(),
      bounds.getEast(),
      bounds.getNorth(),
    ];
    const clusters = this.supercluster.getClusters(bbox, this.map.getZoom());

    for (const cluster of clusters) {
      const longitude = cluster.geometry.coordinates[0];
      const latitude = cluster.geometry.coordinates[1];

      let mediaItemId: string;
      let count: number;
      let expansionZoom: number;

      if ('cluster' in cluster.properties) {
        const leaf = this.supercluster.getLeaves(cluster.id as number, 1)[0];
        mediaItemId = leaf.properties.sampledMediaItemId;

        count = cluster.properties.count;
        expansionZoom = this.supercluster.getClusterExpansionZoom(
          cluster.id as number,
        );
      } else {
        mediaItemId = cluster.properties.sampledMediaItemId;
        count = cluster.properties.count;
        expansionZoom = this.map.getZoom() + 1;
      }

      const componentRef = this.viewContainerRef.createComponent(
        ImageMapMarkerComponent,
      );
      componentRef.setInput('mediaItemId', mediaItemId);
      componentRef.setInput('badgeCount', count);

      if (count === 1) {
        this.markerSubscriptions.add(
          componentRef.instance.markerClick.subscribe(() => {
            this.selectedMediaItemId.set(mediaItemId);
          }),
        );
      } else {
        this.markerSubscriptions.add(
          componentRef.instance.markerClick.subscribe(() => {
            this.map.easeTo({
              center: [longitude, latitude],
              zoom: expansionZoom,
            });
          }),
        );
      }

      const marker = this.mapboxFactory
        .buildMarker(componentRef)
        .setLngLat([longitude, latitude])
        .addTo(this.map);

      this.imageMarkers.push(marker);
    }
  }

  private prepareHeatmapLayer() {
    this.heatmapGeoJson = {
      type: 'FeatureCollection',
      features: this.heatmap().points.map((entry) => ({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [entry.longitude, entry.latitude],
        },
        properties: {
          count: entry.count,
        },
      })),
    };
  }

  private updateHeatmapLayer(showHeatmap: boolean) {
    // Add or update the source
    if (!this.map.getSource(HEATMAP_SOURCE_ID)) {
      this.map.addSource(HEATMAP_SOURCE_ID, {
        type: 'geojson',
        data: this.heatmapGeoJson,
      });

      const beforeLayerId = getFirstSymbolLayerId(this.map);

      // Add the Google Photos-style heatmap layer below map labels
      this.map.addLayer(
        {
          id: HEATMAP_LAYER_ID,
          type: 'heatmap',
          source: HEATMAP_SOURCE_ID,
          maxzoom: 16,
          paint: {
            'heatmap-weight': [
              'interpolate',
              ['linear'],
              ['log10', ['+', ['get', 'count'], 1]],
              0,
              0,
              2.5,
              1,
            ],
            'heatmap-intensity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              0,
              1.0,
              10,
              1.6,
              14,
              2.2,
            ],
            'heatmap-color': [
              'interpolate',
              ['linear'],
              ['heatmap-density'],
              0,
              'rgba(255, 235, 59, 0)',
              0.15,
              'rgba(255, 213, 79, 0.5)',
              0.35,
              'rgba(255, 152, 0, 0.78)',
              0.6,
              'rgba(255, 87, 34, 0.92)',
              0.82,
              'rgba(229, 57, 53, 0.98)',
              1,
              'rgba(183, 28, 28, 1)',
            ],
            'heatmap-radius': [
              'interpolate',
              ['linear'],
              ['zoom'],
              0,
              [
                'interpolate',
                ['linear'],
                ['log10', ['+', ['get', 'count'], 1]],
                0,
                14,
                3,
                30,
              ],
              10,
              [
                'interpolate',
                ['linear'],
                ['log10', ['+', ['get', 'count'], 1]],
                0,
                22,
                3,
                52,
              ],
              14,
              [
                'interpolate',
                ['linear'],
                ['log10', ['+', ['get', 'count'], 1]],
                0,
                26,
                3,
                58,
              ],
            ],
            'heatmap-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13,
              0.85,
              15,
              0.25,
              16,
              0,
            ],
          },
        },
        beforeLayerId,
      );

      // Crossfade into crisp photo density dots at street-level zooms
      this.map.addLayer(
        {
          id: HEATMAP_POINTS_LAYER_ID,
          type: 'circle',
          source: HEATMAP_SOURCE_ID,
          minzoom: 12,
          paint: {
            'circle-radius': [
              'interpolate',
              ['linear'],
              ['zoom'],
              12,
              [
                'interpolate',
                ['linear'],
                ['log10', ['+', ['get', 'count'], 1]],
                0,
                3,
                3,
                7,
              ],
              16,
              [
                'interpolate',
                ['linear'],
                ['log10', ['+', ['get', 'count'], 1]],
                0,
                5,
                3,
                11,
              ],
            ],
            'circle-color': [
              'interpolate',
              ['linear'],
              ['log10', ['+', ['get', 'count'], 1]],
              0,
              '#ffa726',
              1.5,
              '#ff5722',
              3,
              '#e53935',
            ],
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': 1.5,
            'circle-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              12,
              0,
              14,
              0.85,
            ],
            'circle-stroke-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              12,
              0,
              14,
              0.9,
            ],
          },
        },
        beforeLayerId,
      );
    } else {
      // Update the data if the source already exists
      const source = this.map.getSource(HEATMAP_SOURCE_ID) as
        mapboxgl.GeoJSONSource | undefined;
      source?.setData(this.heatmapGeoJson);
    }

    const visibility = showHeatmap ? 'visible' : 'none';
    if (this.map.getLayer(HEATMAP_LAYER_ID)) {
      this.map.setLayoutProperty(HEATMAP_LAYER_ID, 'visibility', visibility);
    }
    if (this.map.getLayer(HEATMAP_POINTS_LAYER_ID)) {
      this.map.setLayoutProperty(
        HEATMAP_POINTS_LAYER_ID,
        'visibility',
        visibility,
      );
    }
  }

  private updateRegionFilterLayer(
    locationRange: ListMediaItemsLocationRange | undefined,
  ) {
    if (!locationRange) {
      if (this.map.getLayer(REGION_FILL_LAYER_ID)) {
        this.map.setLayoutProperty(REGION_FILL_LAYER_ID, 'visibility', 'none');
      }
      if (this.map.getLayer(REGION_OUTLINE_LAYER_ID)) {
        this.map.setLayoutProperty(
          REGION_OUTLINE_LAYER_ID,
          'visibility',
          'none',
        );
      }
      return;
    }

    const circleGeoJson = createCircleGeoJson(
      locationRange.longitude,
      locationRange.latitude,
      locationRange.range,
    );

    if (!this.map.getSource(REGION_SOURCE_ID)) {
      this.map.addSource(REGION_SOURCE_ID, {
        type: 'geojson',
        data: circleGeoJson,
      });

      this.map.addLayer({
        id: REGION_FILL_LAYER_ID,
        type: 'fill',
        source: REGION_SOURCE_ID,
        paint: {
          'fill-color': '#3b82f6',
          'fill-opacity': 0.15,
        },
      });

      this.map.addLayer({
        id: REGION_OUTLINE_LAYER_ID,
        type: 'line',
        source: REGION_SOURCE_ID,
        paint: {
          'line-color': '#3b82f6',
          'line-width': 2,
        },
      });
    } else {
      (this.map.getSource(REGION_SOURCE_ID) as mapboxgl.GeoJSONSource).setData(
        circleGeoJson,
      );
    }

    if (
      this.map.getLayer(REGION_FILL_LAYER_ID) &&
      this.map.getLayer(REGION_OUTLINE_LAYER_ID)
    ) {
      this.map.setLayoutProperty(REGION_FILL_LAYER_ID, 'visibility', 'visible');
      this.map.setLayoutProperty(
        REGION_OUTLINE_LAYER_ID,
        'visibility',
        'visible',
      );
    }
  }

  private emitVisibleTiles() {
    const visibleTiles = this.getVisibleTiles();
    this.visibleTilesChanged.emit(visibleTiles);
  }

  closeMediaViewer() {
    this.selectedMediaItemId.set(null);
  }

  ngOnDestroy() {
    this.map.remove();
    this.clearImageMarkers();
    this.subscriptions.unsubscribe();
  }
}

function getFirstSymbolLayerId(map: mapboxgl.Map): string | undefined {
  const style = map.getStyle();
  if (!style) {
    return undefined;
  }
  const symbolLayer = style.layers.find((layer) => layer.type === 'symbol');
  return symbolLayer ? symbolLayer.id : undefined;
}

function getTheme(isDarkMode: boolean) {
  return isDarkMode
    ? 'mapbox://styles/mapbox/dark-v11'
    : 'mapbox://styles/mapbox/streets-v12';
}

/** Clamp the latitude value from -89.99999 to 89.99999 */
function clampLat(lat: number): number {
  return Math.max(-89.9999, Math.min(89.9999, lat));
}

/** Clamp the longitude value from -179.99999 to 179.99999 */
function clampLng(lng: number): number {
  return Math.max(-179.9999, Math.min(179.9999, lng));
}

function radiusMetersToZoom(radiusMeters: number): number {
  const zoom = Math.log2((EARTH_RADIUS_METERS * Math.PI) / radiusMeters) - 1;
  return Math.max(1, Math.min(18, zoom));
}

function createCircleGeoJson(
  longitude: number,
  latitude: number,
  radiusMeters: number,
  steps = 64,
): GeoJSON.FeatureCollection {
  const latRad = (latitude * Math.PI) / 180;
  const lngRad = (longitude * Math.PI) / 180;
  const angularDistance = radiusMeters / EARTH_RADIUS_METERS;
  const coordinates: [number, number][] = [];

  for (let i = 0; i <= steps; i++) {
    const bearing = (2 * Math.PI * i) / steps;
    const destLat = Math.asin(
      Math.sin(latRad) * Math.cos(angularDistance) +
        Math.cos(latRad) * Math.sin(angularDistance) * Math.cos(bearing),
    );
    const destLng =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latRad),
        Math.cos(angularDistance) - Math.sin(latRad) * Math.sin(destLat),
      );
    coordinates.push([(destLng * 180) / Math.PI, (destLat * 180) / Math.PI]);
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [coordinates],
        },
        properties: {},
      },
    ],
  };
}
