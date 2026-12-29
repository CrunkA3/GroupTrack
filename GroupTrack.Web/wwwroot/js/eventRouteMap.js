import * as maplibregl from 'https://unpkg.com/maplibre-gl@6.23.1/dist/maplibre-gl.mjs';

const maps = new Map();

export function initializeMap(containerId, geoJson) {
    const container = document.getElementById(containerId);

    if (!container) {
        return false;
    }

    removeMap(containerId);

    const map = new maplibregl.Map({
        container: containerId,
        center: [11.39085, 47.27574],
        zoom: 10,
        pitch: 0,
        bearing: 0,
        style: {
            version: 8,
            sources: {
                osm: {
                    type: 'raster',
                    tiles: [
                        'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
                    ],
                    tileSize: 256,
                    attribution: '&copy; OpenStreetMap contributors',
                    maxzoom: 19
                }
            },
            layers: [
                {
                    id: 'osm',
                    type: 'raster',
                    source: 'osm'
                }
            ]
        }
    });

    maps.set(containerId, map);

    map.on('load', () => {

        // GPX-Daten hinzufügen
        map.addSource('gpx', {
            type: 'geojson',
            data: geoJson
        });

        // Tracks: Blau
        map.addLayer({
            id: 'gpx-tracks',
            type: 'line',
            source: 'gpx',
            filter: ['==', ['get', 'kind'], 'track'],
            layout: {
                'line-join': 'round',
                'line-cap': 'round'
            },
            paint: {
                'line-color': '#0078D4',
                'line-width': 4
            }
        });

        // Routes: Orange
        map.addLayer({
            id: 'gpx-routes',
            type: 'line',
            source: 'gpx',
            filter: ['==', ['get', 'kind'], 'route'],
            layout: {
                'line-join': 'round',
                'line-cap': 'round'
            },
            paint: {
                'line-color': '#FF8C00',
                'line-width': 4
            }
        });

        // Waypoints: Rote Kreise
        map.addLayer({
            id: 'gpx-waypoints',
            type: 'circle',
            source: 'gpx',
            filter: ['==', ['get', 'kind'], 'waypoint'],
            paint: {
                'circle-radius': 6,
                'circle-color': '#E53935',
                'circle-stroke-width': 2,
                'circle-stroke-color': '#FFFFFF'
            }
        });

        // Waypoint-Namen anzeigen
        map.addLayer({
            id: 'gpx-waypoint-labels',
            type: 'symbol',
            source: 'gpx',
            filter: ['==', ['get', 'kind'], 'waypoint'],
            layout: {
                'text-field': ['get', 'name'],
                'text-size': 12,
                'text-offset': [0, 1.3],
                'text-anchor': 'top',
                'text-allow-overlap': false
            },
            paint: {
                'text-color': '#222222',
                'text-halo-color': '#FFFFFF',
                'text-halo-width': 2
            }
        });

        // Auf alle GPX-Daten zoomen
        fitGpxBounds(map, geoJson);
    });

    return true;
}

function fitGpxBounds(map, geoJson) {
    const bounds = new maplibregl.LngLatBounds();
    let pointCount = 0;

    for (const feature of geoJson.features) {
        const geometry = feature.geometry;

        if (geometry.type === 'Point') {
            bounds.extend(geometry.coordinates);
            pointCount++;
        }
        else if (geometry.type === 'LineString') {
            for (const coordinate of geometry.coordinates) {
                bounds.extend(coordinate);
                pointCount++;
            }
        }
    }

    if (pointCount === 0)
        return;

    if (pointCount === 1) {
        map.setCenter(bounds.getCenter());
        map.setZoom(14);
    }
    else {
        map.fitBounds(bounds, {
            padding: 40,
            maxZoom: 15,
            duration: 0
        });
    }
}

export function removeMap(containerId) {
    const map = maps.get(containerId);

    if (map) {
        map.remove();
        maps.delete(containerId);
    }
}