import test from 'node:test';
import assert from 'node:assert/strict';
import { extractCompassHeading, needsCompassPermissionPrompt } from '../src/compass.js';

test('needsCompassPermissionPrompt detects iOS Safari requestPermission without triggering on Android', () => {
  const withReq = { requestPermission: async () => 'granted' };
  const iosUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';
  const androidUA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8)';

  assert.equal(needsCompassPermissionPrompt(withReq, iosUA, 5), true);
  assert.equal(needsCompassPermissionPrompt(withReq, androidUA, 5), false);
  assert.equal(needsCompassPermissionPrompt({}, iosUA, 5), false);
  assert.equal(needsCompassPermissionPrompt(undefined, iosUA, 5), false);
});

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
