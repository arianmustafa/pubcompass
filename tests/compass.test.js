import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCompassHeading } from '../src/compass.js';

test('extractCompassHeading reads iOS webkitCompassHeading', () => {
  const res = extractCompassHeading(
    { webkitCompassHeading: 123.4, webkitCompassAccuracy: 10 },
    0
  );
  assert.equal(res.heading, 123.4);
  assert.equal(res.accuracy, 10);
  assert.equal(res.source, 'compass');
});

test('extractCompassHeading reads Android absolute alpha and adjusts for screen rotation', () => {
  const portrait = extractCompassHeading({ absolute: true, alpha: 90 }, 0);
  assert.equal(portrait.heading, 270);

  const landscape = extractCompassHeading({ absolute: true, alpha: 90 }, 90);
  assert.equal(landscape.heading, 0);
});

test('extractCompassHeading ignores non-absolute deviceorientation events', () => {
  const relative = extractCompassHeading({ absolute: false, alpha: 45 }, 0);
  assert.equal(relative, null);
});
