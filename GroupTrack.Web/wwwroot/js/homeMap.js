import * as maplibregl from 'https://unpkg.com/maplibre-gl@6.23.1/dist/maplibre-gl.mjs';

const maps = new Map();
const EVENTS_API = '/api/events';
const POSITIONS_API = '/api/position';
const UPDATE_INTERVAL = 10000;
const TODAY = 'today';
const athleteColors = [
    '#FF3B30', '#007AFF', '#34C759', '#FF9500',
    '#AF52DE', '#00C7BE', '#FF2D55', '#FFD60A'
];

export function initializeMap(containerId, eventId = null, dotNetRef = null) {
    const container = document.getElementById(containerId);
    if (!container) return false;

    // Prevent duplicate maps and polling intervals on Blazor re-render.
    removeMap(containerId);

    const state = {
        map: null,
        disposed: false,
        selectedEventId: eventId == null ? '' : String(eventId),
        timerId: null,
        requestController: null,
        eventsController: null,
        routesController: null,
        athleteMarkers: new Map(),
        athleteColorMap: new Map(),
        fitOnNextUpdate: true,
        // null until the selected event's first response has arrived
        routeFeatures: null,
        athleteBounds: null,
        updateSequence: 0,
        selectedAthleteId: null
    };

    const map = new maplibregl.Map({
        container,
        zoom: 12,
        center: [11, 47],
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
                { id: 'osm', type: 'raster', source: 'osm' },
                {
                    id: 'hills',
                    type: 'hillshade',
                    source: 'hillshadeSource',
                    layout: { visibility: 'visible' },
                    paint: { 'hillshade-shadow-color': '#473B24' }
                }
            ],
            terrain: { source: 'terrainSource', exaggeration: 1 },
            sky: {}
        },
        maxZoom: 18,
        maxPitch: 85
    });

    state.map = map;
    maps.set(containerId, state);

    map.addControl(new maplibregl.NavigationControl({
        visualizePitch: true,
        showZoom: true,
        showCompass: true
    }));
    map.addControl(new maplibregl.TerrainControl({
        source: 'terrainSource',
        exaggeration: 1
    }));

    function getAthleteColor(itemId) {
        if (!state.athleteColorMap.has(itemId)) {
            const index = state.athleteColorMap.size % athleteColors.length;
            state.athleteColorMap.set(itemId, athleteColors[index]);
        }
        return state.athleteColorMap.get(itemId);
    }

    function validPosition(itemId, position) {
        if (itemId == null || !position) return false;
        const { latitude, longitude } = position;
        return Number.isFinite(latitude) && Number.isFinite(longitude) &&
            latitude >= -90 && latitude <= 90 &&
            longitude >= -180 && longitude <= 180 &&
            !(latitude === 0 && longitude === 0);
    }

    function createAthleteGeoJson(tracks) {
        const athletes = new Map();
        for (const track of tracks) {
            const { itemId, userName, displayName, shortName } = track;
            for (const position of track.positions ?? []) {
                if (!validPosition(itemId, position)) continue;
                if (!athletes.has(itemId)) {
                    athletes.set(itemId, {
                        name: userName,
                        displayName,
                        shortName,
                        coordinates: []
                    });
                }
                athletes.get(itemId).coordinates.push([
                    position.longitude, position.latitude
                ]);
            }
        }

        const features = [];
        for (const [itemId, athlete] of athletes) {
            if (athlete.coordinates.length < 2) continue;
            features.push({
                type: 'Feature',
                properties: {
                    itemId,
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
        return { type: 'FeatureCollection', features };
    }

    function updateAthleteMarkers(tracks) {
        const latestPositions = new Map();
        for (const track of tracks) {
            const { itemId, userName, displayName, shortName } = track;
            for (const position of track.positions ?? []) {
                if (!validPosition(itemId, position)) continue;
                latestPositions.set(itemId, {
                    name: displayName || userName || String(itemId),
                    shortName,
                    coordinates: [position.longitude, position.latitude]
                });
            }
        }

        for (const [itemId, athlete] of latestPositions) {
            const existing = state.athleteMarkers.get(itemId);
            if (existing) {
                existing.setLngLat(athlete.coordinates);
                existing.getPopup()?.setText(athlete.name);
                existing.getElement().title = athlete.name;
            } else {
                const marker = new maplibregl.Marker({ color: getAthleteColor(itemId) })
                    .setLngLat(athlete.coordinates)
                    .setPopup(new maplibregl.Popup({ offset: 25 }).setText(athlete.name))
                    .addTo(map);
                marker.getElement().title = athlete.name;
                state.athleteMarkers.set(itemId, marker);
            }
        }

        for (const [itemId, marker] of state.athleteMarkers) {
            if (!latestPositions.has(itemId)) {
                marker.remove();
                state.athleteMarkers.delete(itemId);
            }
        }
        return latestPositions;
    }

    function clearAthletes() {
        const source = map.getSource('athlete-routes');
        source?.setData({ type: 'FeatureCollection', features: [] });
        for (const marker of state.athleteMarkers.values()) marker.remove();
        state.athleteMarkers.clear();
        state.athleteColorMap.clear();
        state.selectedAthleteId = null;
        notifyParticipants([]);
        updateHighlight();
    }

    function notifyParticipants(tracks, message = null) {
        if (!dotNetRef || state.disposed) return;
        const people = tracks.map(track => ({
            itemId: track.itemId,
            name: track.displayName || track.userName || track.itemId,
            color: getAthleteColor(track.itemId),
            hasPosition: (track.positions ?? []).some(p => validPosition(track.itemId, p))
        }));
        dotNetRef.invokeMethodAsync('UpdateParticipants', state.selectedEventId, people, message)
            .catch(error => { if (!state.disposed) console.error('Failed to update participant list:', error); });
    }

    function updateHighlight() {
        const selected = state.selectedAthleteId;
        if (map.getLayer('athlete-routes-layer')) {
            map.setPaintProperty('athlete-routes-layer', 'line-opacity', selected ? 0.3 : 0.9);
            map.setFilter('athlete-highlight-layer', ['==', ['get', 'itemId'], selected ?? '']);
        }
        state.updateHighlight = updateHighlight;
        for (const [id, marker] of state.athleteMarkers) {
            marker.getElement().style.opacity = selected && id !== selected ? '0.4' : '1';
        }
    }

    // Fits once both requests have settled, so the response order does not matter.
    function fitInitialBounds() {
        const { routeFeatures, athleteBounds } = state;
        if (!state.fitOnNextUpdate || !routeFeatures || !athleteBounds) return;
        const { features, latestPositions } = athleteBounds;
        const combined = [...routeFeatures, ...features];
        if (!combined.length && !latestPositions.size) return;
        fitGpxBounds(map, { features: combined }, latestPositions);
        state.fitOnNextUpdate = false;
    }

    async function updateAthletePositions() {
        if (state.disposed || !map.getSource('athlete-routes')) return;
        if (!state.selectedEventId) {
            clearAthletes();
            return;
        }
        if (state.requestController && !state.requestController.signal.aborted) return;
        const controller = new AbortController();
        state.requestController = controller;
        const sequence = ++state.updateSequence;
        const requestedEventId = state.selectedEventId;
        try {
            const url = requestedEventId === TODAY
                ? `${POSITIONS_API}/today?timeZone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`
                : `${POSITIONS_API}?eventId=${encodeURIComponent(requestedEventId)}`;
            const response = await fetch(url, {
                cache: 'no-store',
                credentials: 'same-origin',
                signal: controller.signal
            });
            if (!response.ok) throw new Error(`Positions API returned ${response.status}`);
            const tracks = await response.json();
            if (!Array.isArray(tracks)) throw new Error('Invalid tracks response');
            if (state.disposed || sequence !== state.updateSequence ||
                requestedEventId !== state.selectedEventId) return;

            const geoJson = createAthleteGeoJson(tracks);
            map.getSource('athlete-routes')?.setData(geoJson);
            const latestPositions = updateAthleteMarkers(tracks);
            if (state.selectedAthleteId && !tracks.some(t => t.itemId === state.selectedAthleteId)) {
                state.selectedAthleteId = null;
            }
            notifyParticipants(tracks);
            updateHighlight();
            state.athleteBounds = { features: geoJson.features, latestPositions };
            fitInitialBounds();
        } catch (error) {
            if (error.name !== 'AbortError' && !state.disposed &&
                sequence === state.updateSequence && requestedEventId === state.selectedEventId) {
                console.error('Failed to update athlete positions:', error);
                clearAthletes();
                notifyParticipants([], 'Positionen konnten nicht geladen werden.');
                state.athleteBounds ??= { features: [], latestPositions: new Map() };
                fitInitialBounds();
            }
        } finally {
            if (state.requestController === controller) state.requestController = null;
        }
    }

    function clearEventRoutes() {
        state.routesController?.abort();
        map.getSource('event-routes')?.setData({ type: 'FeatureCollection', features: [] });
    }

    async function loadEventRoutes() {
        clearEventRoutes();
        const eventId = state.selectedEventId;
        if (!eventId || eventId === TODAY || !map.getSource('event-routes')) {
            state.routeFeatures = [];
            fitInitialBounds();
            return;
        }
        const controller = new AbortController();
        state.routesController = controller;
        try {
            const response = await fetch(`${EVENTS_API}/${encodeURIComponent(eventId)}/routes`, {
                cache: 'no-store',
                credentials: 'same-origin',
                signal: controller.signal
            });
            if (!response.ok) throw new Error(`Routes API returned ${response.status}`);
            const routes = await response.json();
            if (!Array.isArray(routes)) throw new Error('Invalid routes response');
            if (state.disposed || state.routesController !== controller ||
                eventId !== state.selectedEventId) return;
            const features = routes
                .filter(r => Array.isArray(r.points) && r.points.length > 1)
                .map(r => ({
                    type: 'Feature',
                    properties: { name: r.name },
                    geometry: { type: 'LineString', coordinates: r.points }
                }));
            map.getSource('event-routes')?.setData({ type: 'FeatureCollection', features });
            state.routeFeatures = features;
            fitInitialBounds();
        } catch (error) {
            if (error.name !== 'AbortError' && !state.disposed &&
                state.routesController === controller && eventId === state.selectedEventId) {
                console.error('Failed to load event routes:', error);
                state.routeFeatures = [];
                fitInitialBounds();
            }
        } finally {
            if (state.routesController === controller) state.routesController = null;
        }
    }

    function selectEvent(id) {
        if (state.disposed) return;
        const newId = id == null ? '' : String(id);
        if (newId === state.selectedEventId) return;
        state.selectedEventId = newId;
        state.fitOnNextUpdate = true;
        state.routeFeatures = null;
        state.athleteBounds = null;
        state.updateSequence++;
        state.requestController?.abort();
        void loadEventRoutes();
        if (map.getSource('athlete-routes')) {
            clearAthletes();
            void updateAthletePositions();
        }
    }
    state.selectEvent = selectEvent;

    async function loadEvents() {
        const controller = new AbortController();
        state.eventsController = controller;
        try {
            const response = await fetch(EVENTS_API, {
                cache: 'no-store',
                credentials: 'same-origin',
                signal: controller.signal
            });
            if (!response.ok) throw new Error(`Events API returned ${response.status}`);
            const events = await response.json();
            if (!Array.isArray(events)) throw new Error('Invalid events response');
            if (state.disposed || controller.signal.aborted) return;
            await dotNetRef?.invokeMethodAsync('UpdateEvents',
                events.filter(e => e.id != null).map(e => ({ id: String(e.id), name: e.name ?? String(e.id) })),
                false);
        } catch (error) {
            if (error.name !== 'AbortError' && !state.disposed) {
                console.error('Failed to load events:', error);
                await dotNetRef?.invokeMethodAsync('UpdateEvents', [], true);
            }
        } finally {
            if (state.eventsController === controller) state.eventsController = null;
        }
    }

    void loadEvents();

    map.on('load', () => {
        if (state.disposed) return;
        map.addSource('event-routes', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] }
        });
        map.addLayer({
            id: 'event-routes-layer',
            type: 'line',
            source: 'event-routes',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
                'line-color': '#6E6E73',
                'line-width': 4,
                'line-opacity': 0.7,
                'line-dasharray': [2, 1]
            }
        });
        void loadEventRoutes();
        map.addSource('athlete-routes', {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] }
        });
        map.addLayer({
            id: 'athlete-routes-layer',
            type: 'line',
            source: 'athlete-routes',
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
                'line-color': ['get', 'color'],
                'line-width': 5,
                'line-opacity': 0.9
            }
        });
        map.addLayer({
            id: 'athlete-highlight-layer',
            type: 'line',
            source: 'athlete-routes',
            filter: ['==', ['get', 'itemId'], ''],
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: {
                'line-color': ['get', 'color'],
                'line-width': 8,
                'line-opacity': 1
            }
        });
        void updateAthletePositions();
        state.timerId = setInterval(updateAthletePositions, UPDATE_INTERVAL);
    });

    return true;
}

export function selectAthlete(containerId, athleteId) {
    const state = maps.get(containerId);
    if (!state || state.disposed) return;
    state.selectedAthleteId = athleteId;
    state.updateHighlight();
}

export function selectMode(containerId, selection) {
    const state = maps.get(containerId);
    if (!state || state.disposed) return;
    state.selectEvent(selection);
}

function fitGpxBounds(map, geoJson, latestPositions = new Map()) {
    const bounds = new maplibregl.LngLatBounds();
    let pointCount = 0;
    for (const feature of geoJson.features) {
        const geometry = feature.geometry;
        if (geometry.type === 'Point') {
            bounds.extend(geometry.coordinates);
            pointCount++;
        } else if (geometry.type === 'LineString') {
            for (const coordinate of geometry.coordinates) {
                bounds.extend(coordinate);
                pointCount++;
            }
        }
    }
    for (const athlete of latestPositions.values()) {
        bounds.extend(athlete.coordinates);
        pointCount++;
    }
    if (pointCount === 0) return;
    if (pointCount === 1) {
        map.setCenter(bounds.getCenter());
        map.setZoom(14);
    } else {
        map.fitBounds(bounds, { padding: 40, maxZoom: 15, duration: 0 });
    }
}

export function removeMap(containerId) {
    const state = maps.get(containerId);
    if (!state) return;
    state.disposed = true;
    if (state.timerId !== null) clearInterval(state.timerId);
    state.requestController?.abort();
    state.eventsController?.abort();
    state.routesController?.abort();
    for (const marker of state.athleteMarkers.values()) marker.remove();
    state.athleteMarkers.clear();
    state.map.remove();
    maps.delete(containerId);
}
