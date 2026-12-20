import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOverpassQuery,
  fetchNearbyPlaces,
  filterPlaces,
  parseOverpassElements,
} from '../src/overpass.js';

test('buildOverpassQuery queries pub, bar, biergarten and excludes nightclub', () => {
  const query = buildOverpassQuery(51.5136, -0.1365, 2500);
  assert.match(query, /pub\|bar\|biergarten/);
  assert.doesNotMatch(query, /nightclub/);
  assert.match(query, /out center tags;/);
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

test('fetchNearbyPlaces fails over across endpoints and widens radius when empty', async () => {
  const calls = [];
  const mockFetch = async (url, options) => {
    calls.push({ url, body: decodeURIComponent(options.body) });

    // Fail first endpoint once
    if (calls.length === 1) {
      return { ok: false, status: 429 };
    }
    // Second endpoint returns empty for 2500m radius
    if (calls.length === 2) {
      return { ok: true, json: async () => ({ elements: [] }) };
    }
    // Widened 10000m radius returns a pub
    return {
      ok: true,
      json: async () => ({
        elements: [
          {
            type: 'node',
            id: 99,
            lat: 51.55,
            lon: -0.14,
            tags: { amenity: 'pub', name: 'The Distant Arms' },
          },
        ],
      }),
    };
  };

  const result = await fetchNearbyPlaces(51.5, -0.14, {
    forceRefresh: true,
    fetchImpl: mockFetch,
    endpoints: ['https://mirror1.example', 'https://mirror2.example'],
  });

  assert.equal(result.radiusMeters, 10000);
  assert.equal(result.places.length, 1);
  assert.equal(result.places[0].name, 'The Distant Arms');
  assert.equal(calls.length, 3);
});
