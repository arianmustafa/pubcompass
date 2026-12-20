import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bearingToCardinal,
  buildMapsUrl,
  calculateBearing,
  detectPreferredUnitSystem,
  estimateWalkMinutes,
  formatDistance,
  haversineDistanceMeters,
  normalizeAngle,
  shortestAngleDelta,
  sortPlacesByDistance,
  stepContinuousAngle,
} from '../src/geo.js';

test('normalizeAngle wraps negative and >360 angles into [0, 360)', () => {
  assert.equal(normalizeAngle(0), 0);
  assert.equal(normalizeAngle(360), 0);
  assert.equal(normalizeAngle(-90), 270);
  assert.equal(normalizeAngle(450), 90);
});

test('shortestAngleDelta always chooses the shortest wraparound path', () => {
  assert.equal(shortestAngleDelta(350, 10), 20);
  assert.equal(shortestAngleDelta(10, 350), -20);
  assert.equal(shortestAngleDelta(90, 270), 180);
  assert.equal(shortestAngleDelta(270, 90), 180);
  assert.equal(shortestAngleDelta(45, 45), 0);
});

test('stepContinuousAngle moves across 359 -> 1 without whipping backwards', () => {
  const next = stepContinuousAngle(355, 5, 0.5);
  assert.equal(next, 360);
});

test('haversineDistanceMeters computes accurate distance', () => {
  // ~1 degree latitude is ~111.19 km
  const dist = haversineDistanceMeters(51.0, 0.0, 52.0, 0.0);
  assert.ok(dist > 111000 && dist < 111400, `Unexpected distance: ${dist}`);
  assert.equal(haversineDistanceMeters(51.5, -0.1, 51.5, -0.1), 0);
});

test('calculateBearing returns correct cardinal bearings', () => {
  const north = calculateBearing(51.5, -0.1, 52.5, -0.1);
  const east = calculateBearing(0, 0, 0, 1);
  const south = calculateBearing(52.5, -0.1, 51.5, -0.1);
  const west = calculateBearing(0, 0, 0, -1);

  assert.ok(north < 0.1 || north > 359.9);
  assert.ok(Math.abs(east - 90) < 0.1);
  assert.ok(Math.abs(south - 180) < 0.1);
  assert.ok(Math.abs(west - 270) < 0.1);
});

test('bearingToCardinal maps angles to 8-point compass directions', () => {
  assert.equal(bearingToCardinal(0), 'N');
  assert.equal(bearingToCardinal(44), 'NE');
  assert.equal(bearingToCardinal(90), 'E');
  assert.equal(bearingToCardinal(225), 'SW');
  assert.equal(bearingToCardinal(355), 'N');
});

test('formatDistance supports metric and imperial units', () => {
  assert.equal(formatDistance(12, 'metric'), '12 m');
  assert.equal(formatDistance(183, 'metric'), '185 m');
  assert.equal(formatDistance(1450, 'metric'), '1.5 km');
  assert.equal(formatDistance(14200, 'metric'), '14 km');

  assert.equal(formatDistance(10, 'imperial'), '11 yd');
  assert.equal(formatDistance(183, 'imperial'), '200 yd');
  assert.equal(formatDistance(805, 'imperial'), '0.5 mi');
  assert.equal(formatDistance(2400, 'imperial'), '1.5 mi');
  assert.equal(estimateWalkMinutes(160), 3);
});

test('detectPreferredUnitSystem picks imperial for US/GB and metric otherwise', () => {
  assert.equal(detectPreferredUnitSystem('en-US'), 'imperial');
  assert.equal(detectPreferredUnitSystem('en-GB'), 'imperial');
  assert.equal(detectPreferredUnitSystem('de-DE'), 'metric');
  assert.equal(detectPreferredUnitSystem('en-IE'), 'metric');
});

test('buildMapsUrl chooses Apple Maps on iOS and Google Maps elsewhere', () => {
  const pub = { name: 'The Red Lion', lat: 51.5, lon: -0.13 };
  const ios = buildMapsUrl(pub, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 5);
  const android = buildMapsUrl(pub, 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5);

  assert.match(ios, /^https:\/\/maps\.apple\.com\//);
  assert.match(ios, /The%20Red%20Lion/);
  assert.match(android, /^https:\/\/www\.google\.com\/maps\/search\//);
});

test('sortPlacesByDistance orders closest places first', () => {
  const places = [
    { id: 'far', name: 'Far Pub', lat: 51.52, lon: -0.13 },
    { id: 'near', name: 'Near Pub', lat: 51.5137, lon: -0.1364 },
  ];
  const sorted = sortPlacesByDistance(places, 51.5136, -0.1365);
  assert.equal(sorted[0].id, 'near');
  assert.equal(sorted[1].id, 'far');
  assert.ok(sorted[0].distanceMeters < sorted[1].distanceMeters);
});
