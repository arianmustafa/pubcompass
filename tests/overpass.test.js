import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOverpassQuery,
  buildPhotonUrl,
  fetchNearbyPlaces,
  fetchPlaceDetails,
  filterPlaces,
  parseOverpassElements,
  parsePhotonFeatures,
} from '../src/overpass.js';

test('buildPhotonUrl includes pub, bar, biergarten tags and radius in km', () => {
  const url = buildPhotonUrl(51.5136, -0.1365, 2000);
  assert.match(url, /radius=2/);
  assert.match(url, /osm_tag=amenity%3Apub/);
  assert.match(url, /osm_tag=amenity%3Abar/);
  assert.match(url, /osm_tag=amenity%3Abiergarten/);
  assert.doesNotMatch(url, /nightclub/);
});

test('parsePhotonFeatures extracts pubs/bars/biergartens and skips non-matching entries', () => {
  const features = [
    {
      geometry: { coordinates: [-0.1365, 51.5136] },
      properties: {
        osm_type: 'W',
        osm_id: 273697641,
        osm_key: 'amenity',
        osm_value: 'pub',
        name: 'The John Snow',
        housenumber: '39',
        street: 'Broadwick Street',
        city: 'London',
      },
    },
    {
      geometry: { coordinates: [-0.13, 51.51] },
      properties: {
        osm_type: 'N',
        osm_id: 99,
        osm_key: 'amenity',
        osm_value: 'nightclub',
        name: 'Some Club',
      },
    },
  ];

  const parsed = parsePhotonFeatures(features);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'way/273697641');
  assert.equal(parsed[0].name, 'The John Snow');
  assert.equal(parsed[0].address, '39 Broadwick Street, London');
});

test('buildOverpassQuery uses exact amenity tags, bbox, and excludes nightclub', () => {
  const query = buildOverpassQuery(51.5136, -0.1365, 2000);
  assert.match(query, /"amenity"="pub"/);
  assert.match(query, /"amenity"="bar"/);
  assert.match(query, /"amenity"="biergarten"/);
  assert.doesNotMatch(query, /nightclub/);
  assert.doesNotMatch(query, /around:/);
  assert.match(query, /out center tags;/);

  const datelineQuery = buildOverpassQuery(0, 179.99, 5000);
  assert.match(datelineQuery, /around:5000/);
});

test('parseOverpassElements parses nodes & ways and excludes nightclubs', () => {
  const elements = [
    {
      type: 'node',
      id: 1,
      lat: 51.514,
      lon: -0.134,
      tags: {
        amenity: 'pub',
        name: 'The Red Lion',
        opening_hours: 'Mo-Su 11:00-23:00',
        'addr:housenumber': '12',
        'addr:street': 'King Street',
      },
    },
    {
      type: 'way',
      id: 2,
      center: { lat: 51.515, lon: -0.135 },
      tags: { amenity: 'biergarten', name: 'Oak Tree Garden' },
    },
    {
      type: 'node',
      id: 3,
      lat: 51.516,
      lon: -0.136,
      tags: { amenity: 'nightclub', name: 'Loud Club' },
    },
    {
      type: 'node',
      id: 4,
      lat: 51.517,
      lon: -0.137,
      tags: { amenity: 'bar', nightclub: 'yes', name: 'Clubby Bar' },
    },
    {
      type: 'node',
      id: 5,
      lat: 51.518,
      lon: -0.138,
      tags: { amenity: 'bar' },
    },
  ];

  const parsed = parseOverpassElements(elements);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].name, 'The Red Lion');
  assert.equal(parsed[0].address, '12 King Street');
  assert.equal(parsed[1].type, 'biergarten');
  assert.equal(parsed[1].lat, 51.515);
  assert.equal(parsed[2].name, 'Unnamed Bar');
});

test('filterPlaces supports pubs-only mode and skipped IDs', () => {
  const places = [
    { id: '1', type: 'pub' },
    { id: '2', type: 'bar' },
    { id: '3', type: 'biergarten' },
    { id: '4', type: 'pub' },
  ];

  assert.equal(filterPlaces(places, { mode: 'all' }).length, 4);
  assert.equal(filterPlaces(places, { mode: 'pub' }).length, 2);
  assert.deepEqual(
    filterPlaces(places, { mode: 'pub', skippedIds: new Set(['1']) }).map((p) => p.id),
    ['4']
  );
});

test('fetchNearbyPlaces falls back from Photon to Overpass and widens radius when empty', async () => {
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);

    // Call 1: Photon fails with 503
    if (calls.length === 1) {
      return { ok: false, status: 503 };
    }
    // Call 2: Overpass mirror 1 returns HTML-200 error
    if (calls.length === 2) {
      return {
        ok: true,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        json: async () => {
          throw new SyntaxError('Unexpected token <');
        },
      };
    }
    // Call 3: Overpass mirror 2 returns valid empty list for 2km
    if (calls.length === 3) {
      return {
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ elements: [] }),
      };
    }
    // Call 4: Widened 5km radius succeeds via Photon
    return {
      ok: true,
      json: async () => ({
        features: [
          {
            geometry: { coordinates: [-0.14, 51.55] },
            properties: {
              osm_type: 'N',
              osm_id: 99,
              osm_key: 'amenity',
              osm_value: 'pub',
              name: 'The Distant Arms',
            },
          },
        ],
      }),
    };
  };

  const result = await fetchNearbyPlaces(51.5, -0.14, {
    forceRefresh: true,
    fetchImpl: mockFetch,
    photonEndpoint: 'https://photon.example/reverse',
    endpoints: ['https://m1.example', 'https://m2.example'],
  });

  assert.equal(result.radiusMeters, 5000);
  assert.equal(result.places.length, 1);
  assert.equal(result.places[0].name, 'The Distant Arms');
  assert.equal(calls.length, 4);
});

test('fetchNearbyPlaces translates abort/timeout into a clean user-facing error', async () => {
  const hangingFetch = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        const err = new Error('signal is aborted without reason');
        err.name = 'AbortError';
        reject(err);
      });
    });

  await assert.rejects(
    () =>
      fetchNearbyPlaces(51.5, -0.14, {
        forceRefresh: true,
        fetchImpl: hangingFetch,
        photonEndpoint: 'https://hanging-photon.example',
        endpoints: ['https://hanging.example'],
        timeoutMs: 25,
      }),
    /OpenStreetMap servers are busy right now/
  );
});

test('fetchPlaceDetails fetches OSM element tags and skips non-OSM IDs', async () => {
  assert.equal(await fetchPlaceDetails({ id: 'demo/1', type: 'pub' }), null);

  let requestedUrl = null;
  const mockFetch = async (url) => {
    requestedUrl = url;
    return {
      ok: true,
      json: async () => ({
        elements: [
          {
            tags: {
              opening_hours: 'Mo-Su 12:00-23:00',
              outdoor_seating: 'yes',
              'addr:housenumber': '39',
              'addr:street': 'Broadwick Street',
            },
          },
        ],
      }),
    };
  };

  const details = await fetchPlaceDetails(
    { id: 'way/273697641', type: 'pub' },
    { fetchImpl: mockFetch, baseUrl: 'https://osm.example/api/0.6' }
  );

  assert.equal(requestedUrl, 'https://osm.example/api/0.6/way/273697641.json');
  assert.equal(details.openingHours, 'Mo-Su 12:00-23:00');
  assert.equal(details.outdoorSeating, true);
  assert.equal(details.address, '39 Broadwick Street');
});
