import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateOpeningHours } from '../src/hours.js';

function makeDate(year, month, day, hour, minute) {
  return new Date(year, month - 1, day, hour, minute, 0);
}

test('evaluateOpeningHours handles 24/7 and simple daily ranges', () => {
  const noon = makeDate(2026, 6, 15, 12, 0); // Monday
  assert.deepEqual(evaluateOpeningHours('24/7', noon), { status: 'open', label: 'Open' });
  assert.deepEqual(evaluateOpeningHours('11:00-23:00', noon), { status: 'open', label: 'Open' });
  assert.deepEqual(evaluateOpeningHours('14:00-23:00', noon), { status: 'closed', label: 'Closed' });
});

test('evaluateOpeningHours handles day ranges and later override rules', () => {
  const mon = makeDate(2026, 6, 15, 18, 0); // Monday 18:00
  const sun = makeDate(2026, 6, 21, 11, 30); // Sunday 11:30
  const sunNoon = makeDate(2026, 6, 21, 12, 30); // Sunday 12:30

  const spec = 'Mo-Sa 11:00-23:00; Su 12:00-22:30';
  assert.equal(evaluateOpeningHours(spec, mon).status, 'open');
  assert.equal(evaluateOpeningHours(spec, sun).status, 'closed');
  assert.equal(evaluateOpeningHours(spec, sunNoon).status, 'open');

  assert.equal(evaluateOpeningHours('Mo-Su 11:00-23:00; Mo off', mon).status, 'closed');
});

test('evaluateOpeningHours handles overnight closing times past midnight', () => {
  const satEarly = makeDate(2026, 6, 20, 1, 30); // Saturday 01:30
  const satLate = makeDate(2026, 6, 20, 3, 0); // Saturday 03:00
  const spec = 'Fr-Sa 18:00-02:00';

  assert.equal(evaluateOpeningHours(spec, satEarly).status, 'open');
  assert.equal(evaluateOpeningHours(spec, satLate).status, 'closed');
});

test('evaluateOpeningHours handles split shifts and plus open-end syntax', () => {
  const lunch = makeDate(2026, 6, 16, 13, 0);
  const gap = makeDate(2026, 6, 16, 15, 30);
  const evening = makeDate(2026, 6, 16, 20, 0);
  const spec = 'Mo-Fr 11:30-14:30,17:00-23:00+';

  assert.equal(evaluateOpeningHours(spec, lunch).status, 'open');
  assert.equal(evaluateOpeningHours(spec, gap).status, 'closed');
  assert.equal(evaluateOpeningHours(spec, evening).status, 'open');
});

test('evaluateOpeningHours returns unknown for complex or seasonal rules', () => {
  const date = makeDate(2026, 6, 16, 18, 0);
  assert.equal(evaluateOpeningHours('Mo-Fr 12:00-23:00; PH off', date).status, 'unknown');
  assert.equal(evaluateOpeningHours('May-Sep 12:00-sunset', date).status, 'unknown');
  assert.equal(evaluateOpeningHours(null, date).status, 'unknown');
});
