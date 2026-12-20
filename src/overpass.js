import { haversineDistanceMeters } from './geo.js';

export const ALLOWED_AMENITIES = Object.freeze(['pub', 'bar', 'biergarten']);

export const PHOTON_ENDPOINT = 'https://photon.komoot.io/reverse';
export const OSM_ELEMENT_BASE = 'https://api.openstreetmap.org/api/0.6';

export const OVERPASS_ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

const SEARCH_RADII_METERS = [2000, 5000, 15000];
const CACHE_KEY = 'pubcompass_osm_cache_v1';
const CACHE_MAX_AGE_MS = 30 * 60 * 1000;
const CACHE_MAX_DRIFT_METERS = 500;
const REQUEST_TIMEOUT_MS = 9000;

export function buildPhotonUrl(lat, lon, radiusMeters, endpoint = PHOTON_ENDPOINT) {
  const radiusKm = Math.max(0.5, radiusMeters / 1000);
  const params = new URLSearchParams({
    lat: Number(lat).toFixed(6),
    lon: Number(lon).toFixed(6),
    radius: String(radiusKm),
    limit: '50',
  });
  for (const amenity of ALLOWED_AMENITIES) {
    params.append('osm_tag', `amenity:${amenity}`);
  }
  return `${endpoint}?${params.toString()}`;
}

export function buildOverpassQuery(lat, lon, radiusMeters) {
  const safeLat = Number(lat);
  const safeLon = Number(lon);
  const safeRadius = Math.round(radiusMeters);

  const dLat = safeRadius / 111320;
  const cosLat = Math.max(0.01, Math.cos((safeLat * Math.PI) / 180));
  const dLon = safeRadius / (111320 * cosLat);

  const crossesAntimeridian = safeLon - dLon < -180 || safeLon + dLon > 180;
  const areaFilter = crossesAntimeridian
    ? `(around:${safeRadius},${safeLat.toFixed(6)},${safeLon.toFixed(6)})`
    : `(${Math.max(-90, safeLat - dLat).toFixed(5)},${(safeLon - dLon).toFixed(5)},${Math.min(90, safeLat + dLat).toFixed(5)},${(safeLon + dLon).toFixed(5)})`;

  return `[out:json][timeout:10];
(
  nwr["amenity"="pub"]${areaFilter};
  nwr["amenity"="bar"]${areaFilter};
  nwr["amenity"="biergarten"]${areaFilter};
);
out center tags;`;
}

function buildAddress(tags) {
  const parts = [];
  const streetLine = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ').trim();
  if (streetLine) parts.push(streetLine);
  if (tags['addr:city']) parts.push(tags['addr:city']);
  return parts.join(', ') || null;
}

function fallbackVenueName(amenity) {
  if (amenity === 'biergarten') return 'Unnamed Beer Garden';
  if (amenity === 'bar') return 'Unnamed Bar';
  return 'Unnamed Pub';
}

export function parsePhotonFeatures(features) {
  if (!Array.isArray(features)) return [];

  const seen = new Set();
  const places = [];

  for (const feature of features) {
    const props = feature?.properties;
    const coords = feature?.geometry?.coordinates;
    if (!props || !Array.isArray(coords) || coords.length < 2) continue;
    if (props.osm_key !== 'amenity' || !ALLOWED_AMENITIES.includes(props.osm_value)) continue;

    const [lon, lat] = coords;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const typeMap = { N: 'node', W: 'way', R: 'relation' };
    const osmType = typeMap[props.osm_type] || props.osm_type || 'node';
    const id = `${osmType}/${props.osm_id}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const streetLine = [props.housenumber, props.street].filter(Boolean).join(' ').trim();
    const address = [streetLine, props.city].filter(Boolean).join(', ') || null;

    places.push({
      id,
      name: (props.name || fallbackVenueName(props.osm_value)).trim(),
      type: props.osm_value,
      lat,
      lon,
      openingHours: null,
      address,
      outdoorSeating: props.osm_value === 'biergarten',
      website: null,
    });
  }

  return places;
}

export function parseOverpassElements(elements) {
  if (!Array.isArray(elements)) return [];

  const seen = new Set();
  const places = [];

  for (const el of elements) {
    const tags = el?.tags;
    if (!tags) continue;

    const amenity = tags.amenity;
    if (!ALLOWED_AMENITIES.includes(amenity)) continue;
    if (tags.nightclub === 'yes' || tags.bar === 'nightclub') continue;

    const lat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
    const lon = typeof el.lon === 'number' ? el.lon : el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const id = `${el.type}/${el.id}`;
    if (seen.has(id)) continue;
    seen.add(id);

    places.push({
      id,
      name: (tags.name || tags.official_name || tags.brand || fallbackVenueName(amenity)).trim(),
      type: amenity,
      lat,
      lon,
      openingHours: tags.opening_hours || null,
      address: buildAddress(tags),
      outdoorSeating: tags.outdoor_seating === 'yes' || amenity === 'biergarten',
      website: tags.website || tags['contact:website'] || null,
    });
  }

  return places;
}

export function filterPlaces(places, { mode = 'all', skippedIds = new Set() } = {}) {
  return places.filter((place) => {
    if (skippedIds.has(place.id)) return false;
    if (mode === 'pub') return place.type === 'pub';
    if (mode === 'biergarten') return place.type === 'biergarten';
    return ALLOWED_AMENITIES.includes(place.type);
  });
}

export function loadCachedPlaces(lat, lon, now = Date.now(), storage = globalThis.localStorage) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw);
    if (!cached || !Array.isArray(cached.places)) return null;

    const age = now - cached.fetchedAt;
    if (age > CACHE_MAX_AGE_MS || age < 0) return null;

    const drift = haversineDistanceMeters(lat, lon, cached.centerLat, cached.centerLon);
    if (drift > CACHE_MAX_DRIFT_METERS) return null;

    return cached;
  } catch {
    return null;
  }
}

export function saveCachedPlaces(
  lat,
  lon,
  radiusMeters,
  places,
  now = Date.now(),
  storage = globalThis.localStorage
) {
  if (!storage) return;
  try {
    storage.setItem(
      CACHE_KEY,
      JSON.stringify({
        centerLat: lat,
        centerLon: lon,
        radiusMeters,
        fetchedAt: now,
        places,
      })
    );
  } catch {
    // Storage may be unavailable in private browsing
  }
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (timedOut || err?.name === 'AbortError') {
      throw new Error('Request timed out');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function queryPhoton(lat, lon, radiusMeters, fetchImpl, timeoutMs, photonEndpoint) {
  const url = buildPhotonUrl(lat, lon, radiusMeters, photonEndpoint);
  const response = await fetchWithTimeout(fetchImpl, url, { method: 'GET' }, timeoutMs);
  if (!response.ok) {
    throw new Error(`Photon HTTP ${response.status}`);
  }
  const data = await response.json();
  if (!data || !Array.isArray(data.features)) {
    throw new Error('Photon returned invalid payload');
  }
  return parsePhotonFeatures(data.features);
}

async function queryOverpassEndpoint(endpoint, query, fetchImpl, timeoutMs) {
  const response = await fetchWithTimeout(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      },
      body: `data=${encodeURIComponent(query)}`,
    },
    timeoutMs
  );

  if (!response.ok) {
    throw new Error(`Overpass HTTP ${response.status}`);
  }

  // Overpass mirrors sometimes return HTTP 200 with an HTML runtime error body.
  const contentType = response.headers?.get?.('content-type') || '';
  if (contentType && !contentType.includes('json')) {
    throw new Error('Overpass returned non-JSON response');
  }

  const data = await response.json();
  if (!data || !Array.isArray(data.elements)) {
    throw new Error('Overpass returned invalid payload');
  }

  return parseOverpassElements(data.elements);
}

export async function fetchNearbyPlaces(
  lat,
  lon,
  {
    forceRefresh = false,
    fetchImpl = globalThis.fetch,
    photonEndpoint = PHOTON_ENDPOINT,
    endpoints = OVERPASS_ENDPOINTS,
    timeoutMs = REQUEST_TIMEOUT_MS,
    onStatus = () => {},
  } = {}
) {
  if (!forceRefresh) {
    const cached = loadCachedPlaces(lat, lon);
    if (cached && cached.places.length > 0) {
      return {
        places: cached.places,
        radiusMeters: cached.radiusMeters,
        fromCache: true,
        fetchedAt: cached.fetchedAt,
      };
    }
  }

  for (const radius of SEARCH_RADII_METERS) {
    const radiusLabel = radius >= 1000 ? `${radius / 1000} km` : `${radius} m`;
    onStatus(`Searching within ${radiusLabel}…`);

    let radiusSucceeded = false;
    let places = [];

    if (photonEndpoint) {
      try {
        places = await queryPhoton(lat, lon, radius, fetchImpl, timeoutMs, photonEndpoint);
        radiusSucceeded = true;
      } catch {
        // Fall through to Overpass mirrors
      }
    }

    if (!radiusSucceeded) {
      const query = buildOverpassQuery(lat, lon, radius);
      for (const endpoint of endpoints) {
        try {
          places = await queryOverpassEndpoint(endpoint, query, fetchImpl, timeoutMs);
          radiusSucceeded = true;
          break;
        } catch {
          // Try next mirror
        }
      }
    }

    if (!radiusSucceeded) {
      throw new Error('OpenStreetMap servers are busy right now. Tap Refresh to try again.');
    }

    if (places.length > 0 || radius === SEARCH_RADII_METERS[SEARCH_RADII_METERS.length - 1]) {
      saveCachedPlaces(lat, lon, radius, places);
      return {
        places,
        radiusMeters: radius,
        fromCache: false,
        fetchedAt: Date.now(),
      };
    }
  }

  return {
    places: [],
    radiusMeters: SEARCH_RADII_METERS[SEARCH_RADII_METERS.length - 1],
    fromCache: false,
    fetchedAt: Date.now(),
  };
}

export async function fetchPlaceDetails(
  place,
  { fetchImpl = globalThis.fetch, baseUrl = OSM_ELEMENT_BASE, timeoutMs = 6000 } = {}
) {
  if (!place?.id) return null;
  const match = String(place.id).match(/^(node|way|relation)\/(\d+)$/);
  if (!match) return null;

  const [, osmType, osmId] = match;
  const url = `${baseUrl}/${osmType}/${osmId}.json`;

  const response = await fetchWithTimeout(fetchImpl, url, { method: 'GET' }, timeoutMs);
  if (!response.ok) return null;

  const data = await response.json();
  const tags = data?.elements?.[0]?.tags;
  if (!tags) return null;

  return {
    openingHours: tags.opening_hours || null,
    outdoorSeating: tags.outdoor_seating === 'yes' || place.type === 'biergarten',
    website: tags.website || tags['contact:website'] || null,
    address: buildAddress(tags),
  };
}
