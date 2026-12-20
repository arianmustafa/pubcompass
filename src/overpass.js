import { haversineDistanceMeters } from './geo.js';

export const ALLOWED_AMENITIES = Object.freeze(['pub', 'bar', 'biergarten']);

export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const SEARCH_RADII_METERS = [2500, 10000, 25000];
const CACHE_KEY = 'pubcompass_osm_cache_v1';
const CACHE_MAX_AGE_MS = 30 * 60 * 1000;
const CACHE_MAX_DRIFT_METERS = 500;

export function buildOverpassQuery(lat, lon, radiusMeters) {
  const safeLat = Number(lat).toFixed(6);
  const safeLon = Number(lon).toFixed(6);
  const safeRadius = Math.round(radiusMeters);

  return `[out:json][timeout:15];
(
  nwr["amenity"~"^(pub|bar|biergarten)$"](around:${safeRadius},${safeLat},${safeLon});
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

    const fallbackName =
      amenity === 'biergarten'
        ? 'Unnamed Beer Garden'
        : amenity === 'bar'
          ? 'Unnamed Bar'
          : 'Unnamed Pub';

    places.push({
      id,
      name: (tags.name || tags.official_name || tags.brand || fallbackName).trim(),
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

async function queryEndpoint(endpoint, query, fetchImpl, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'application/json',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Overpass HTTP ${response.status}`);
    }

    const data = await response.json();
    return parseOverpassElements(data.elements);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchNearbyPlaces(
  lat,
  lon,
  {
    forceRefresh = false,
    fetchImpl = globalThis.fetch,
    endpoints = OVERPASS_ENDPOINTS,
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

  let lastError = null;

  for (const radius of SEARCH_RADII_METERS) {
    const radiusLabel = radius >= 1000 ? `${radius / 1000} km` : `${radius} m`;
    onStatus(`Searching within ${radiusLabel}…`);
    const query = buildOverpassQuery(lat, lon, radius);

    let radiusSucceeded = false;
    for (const endpoint of endpoints) {
      try {
        const places = await queryEndpoint(endpoint, query, fetchImpl);
        radiusSucceeded = true;
        if (places.length > 0 || radius === SEARCH_RADII_METERS[SEARCH_RADII_METERS.length - 1]) {
          saveCachedPlaces(lat, lon, radius, places);
          return {
            places,
            radiusMeters: radius,
            fromCache: false,
            fetchedAt: Date.now(),
          };
        }
        break;
      } catch (err) {
        lastError = err;
      }
    }

    if (!radiusSucceeded) {
      throw lastError || new Error('Could not reach OpenStreetMap Overpass servers.');
    }
  }

  return {
    places: [],
    radiusMeters: SEARCH_RADII_METERS[SEARCH_RADII_METERS.length - 1],
    fromCache: false,
    fetchedAt: Date.now(),
  };
}
