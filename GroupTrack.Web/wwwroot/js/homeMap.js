import * as maplibregl from 'https://unpkg.com/maplibre-gl@6.23.1/dist/maplibre-gl.mjs';

const maps = new Map();

export function initializeMap(containerId, eventId) {
    const container = document.getElementById(containerId);

    if (!container) {
        return false;
    }

    const map = new maplibregl.Map({
        container: containerId,
        zoom: 12,
        center: [11.39085, 47.27574],
        pitch: 70,
        hash: true,
        style: {
            version: 8,
            sources: {
                osm: {
                    type: 'raster',
                    tiles: ['https://a.tile.openstreetmap.org/{z}/{x}/{y}.png'],
                    tileSize: 256,
                    attribution: '&copy; OpenStreetMap Contributors',
                    maxzoom: 19
                },
                // Use a different source for terrain and hillshade layers, to improve render quality
                terrainSource: {
                    type: 'raster-dem',
                    url: 'https://tiles.mapterhorn.com/tilejson.json'
                },
                hillshadeSource: {
                    type: 'raster-dem',
                    url: 'https://tiles.mapterhorn.com/tilejson.json'
                }
            },
            layers: [
                {
                    id: 'osm',
                    type: 'raster',
                    source: 'osm'
                },
                {
                    id: 'hills',
                    type: 'hillshade',
                    source: 'hillshadeSource',
                    layout: { visibility: 'visible' },
                    paint: { 'hillshade-shadow-color': '#473B24' }
                }
            ],
            terrain: {
                source: 'terrainSource',
                exaggeration: 1
            },
            sky: {}
        },
        maxZoom: 18,
        maxPitch: 85
    });

    map.addControl(
        new maplibregl.NavigationControl({
            visualizePitch: true,
            showZoom: true,
            showCompass: true
        })
    );

    map.addControl(
        new maplibregl.TerrainControl({
            source: 'terrainSource',
            exaggeration: 1
        })
    );



    // ============================================
    // Athlete tracking
    // ============================================

    const API_URL = '/api/position';
    const UPDATE_INTERVAL = 10000;

    // Farben für unterschiedliche Sportler
    const athleteColors = [
        '#FF3B30',
        '#007AFF',
        '#34C759',
        '#FF9500',
        '#AF52DE',
        '#00C7BE',
        '#FF2D55',
        '#FFD60A'
    ];

    const athleteColorMap = new Map();

    function getAthleteColor(itemId) {
        if (!athleteColorMap.has(itemId)) {
            const index = athleteColorMap.size % athleteColors.length;
            athleteColorMap.set(itemId, athleteColors[index]);
        }

        return athleteColorMap.get(itemId);
    }

    // API-Positionen in GeoJSON umwandeln
    function createAthleteGeoJson(tracks) {

        const athletes = new Map();

        for (const track of tracks) {
            const {
                itemId,
                userName,
                displayName,
                shortName,
            } = track;

            for (const position of track.positions) {
                const {
                    latitude,
                    longitude
                } = position;

                // Ungültige Koordinaten ignorieren
                if (
                    !itemId ||
                    !Number.isFinite(latitude) ||
                    !Number.isFinite(longitude) ||
                    latitude < -90 ||
                    latitude > 90 ||
                    longitude < -180 ||
                    longitude > 180 ||
                    (latitude === 0 && longitude === 0)
                ) {
                    continue;
                }

                if (!athletes.has(itemId)) {
                    athletes.set(itemId, {
                        name: userName,
                        displayName: displayName,
                        shortName: shortName,
                        coordinates: []
                    });
                }

                athletes.get(itemId).coordinates.push([
                    longitude,
                    latitude
                ]);
            }
        }

        const features = [];

        for (const [itemId, athlete] of athletes) {

            // Eine Linie benötigt mindestens zwei Positionen
            if (athlete.coordinates.length < 2) {
                continue;
            }

            features.push({
                type: 'Feature',
                properties: {
                    itemId: itemId,
                    name: athlete.name,
                    displayName: athlete.displayName,
                    shortName: athlete.shortName,
                    color: getAthleteColor(itemId)
                },
                geometry: {
                    type: 'LineString',
                    coordinates: athlete.coordinates
                }
            });
        }

        return {
            type: 'FeatureCollection',
            features: features
        };
    }

    // ============================================
    // Athlete markers
    // ============================================

    const athleteMarkers = new Map();

    function updateAthleteMarkers(tracks) {

        const latestPositions = new Map();


        // Letzte gültige Position jedes Sportlers ermitteln
        for (const track of tracks) {
            const {
                itemId,
                userName,
                displayName,
                shortName,
            } = track;

            for (const position of track.positions) {

                const {
                    latitude,
                    longitude
                } = position;

                if (
                    !itemId ||
                    !Number.isFinite(latitude) ||
                    !Number.isFinite(longitude) ||
                    latitude < -90 ||
                    latitude > 90 ||
                    longitude < -180 ||
                    longitude > 180 ||
                    (latitude === 0 && longitude === 0)
                ) {
                    continue;
                }

                latestPositions.set(itemId, {
                    name: displayName,
                    shortName: shortName,
                    coordinates: [longitude, latitude]
                });
            }
        }

        // Marker erstellen oder aktualisieren
        for (const [itemId, athlete] of latestPositions) {

            const existingMarker = athleteMarkers.get(itemId);

            if (existingMarker) {

                // Bestehenden Marker verschieben
                existingMarker.setLngLat(athlete.coordinates);

            } else {

                const color = getAthleteColor(itemId);

                const popup = new maplibregl.Popup({
                    offset: 25
                }).setText(athlete.name || itemId);

                const marker = new maplibregl.Marker({
                    color: color
                })
                    .setLngLat(athlete.coordinates)
                    .setPopup(popup)
                    .addTo(map);

                // Tooltip beim Darüberfahren
                marker.getElement().title = athlete.name || itemId;

                athleteMarkers.set(itemId, marker);
            }
        }

        // Marker entfernen, wenn Sportler nicht mehr vorkommen
        for (const [itemId, marker] of athleteMarkers) {

            if (!latestPositions.has(itemId)) {

                marker.remove();
                athleteMarkers.delete(itemId);
            }
        }
    }


    // Positionen von API laden
    let isUpdatingPositions = false;

    async function updateAthletePositions() {

        // Überlappende API-Aufrufe verhindern
        if (isUpdatingPositions) {
            return;
        }

        isUpdatingPositions = true;

        try {

            const response = await fetch(API_URL, {
                cache: 'no-store'
            });

            if (!response.ok) {
                throw new Error(
                    `API returned ${response.status}`
                );
            }

            const tracks = await response.json();

            if (!Array.isArray(tracks)) {
                throw new Error('Invalid tracks response');
            }

            // Strecken aktualisieren
            const geoJson = createAthleteGeoJson(tracks);

            const source = map.getSource('athlete-routes');

            if (source) {
                source.setData(geoJson);
            }

            // Marker aktualisieren
            updateAthleteMarkers(tracks);

            // Auf alle GPX-Daten zoomen
            fitGpxBounds(map, geoJson);

        } catch (error) {

            console.error(
                'Failed to update athlete positions:',
                error
            );

        } finally {

            isUpdatingPositions = false;
        }
    }

    // Initialisierung nach dem Laden der Karte
    map.on('load', () => {

        map.addSource('athlete-routes', {
            type: 'geojson',
            data: {
                type: 'FeatureCollection',
                features: []
            }
        });

        map.addLayer({
            id: 'athlete-routes-layer',
            type: 'line',
            source: 'athlete-routes',
            layout: {
                'line-join': 'round',
                'line-cap': 'round'
            },
            paint: {
                'line-color': ['get', 'color'],
                'line-width': 5,
                'line-opacity': 0.9
            }
        });

        // Sofort Positionen laden
        updateAthletePositions();

        // Anschließend regelmäßig aktualisieren
        setInterval(
            updateAthletePositions,
            UPDATE_INTERVAL
        );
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