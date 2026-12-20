const DAY_INDEX = {
  su: 0,
  mo: 1,
  tu: 2,
  we: 3,
  th: 4,
  fr: 5,
  sa: 6,
};

const DAY_TOKEN_RE = /^(mo|tu|we|th|fr|sa|su)$/i;
const DAY_RANGE_RE = /^(mo|tu|we|th|fr|sa|su)-(mo|tu|we|th|fr|sa|su)$/i;
const TIME_RANGE_RE = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})\+?$/;

function expandDaySpec(spec) {
  const days = new Set();
  for (const part of spec.split(',')) {
    const token = part.trim().toLowerCase();
    if (!token) return null;

    const single = token.match(DAY_TOKEN_RE);
    if (single) {
      days.add(DAY_INDEX[single[1]]);
      continue;
    }

    const range = token.match(DAY_RANGE_RE);
    if (range) {
      let cur = DAY_INDEX[range[1]];
      const end = DAY_INDEX[range[2]];
      for (let i = 0; i < 7; i++) {
        days.add(cur);
        if (cur === end) break;
        cur = (cur + 1) % 7;
      }
      continue;
    }

    return null;
  }
  return days;
}

function parseTimeRanges(spec) {
  const ranges = [];
  for (const part of spec.split(',')) {
    const match = part.trim().match(TIME_RANGE_RE);
    if (!match) return null;

    const startH = Number(match[1]);
    const startM = Number(match[2]);
    const endH = Number(match[3]);
    const endM = Number(match[4]);

    if (startH > 24 || startM > 59 || endH > 36 || endM > 59) return null;

    const start = startH * 60 + startM;
    let end = endH * 60 + endM;
    if (end <= start) {
      end += 24 * 60;
    }
    ranges.push({ start, end });
  }
  return ranges.length > 0 ? ranges : null;
}

function parseRule(rawRule) {
  const rule = rawRule.trim();
  if (!rule) return null;

  // Reject seasonal, public holiday, or solar-time rules we cannot evaluate reliably.
  if (/\b(ph|sh|sunrise|sunset|dawn|dusk|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(rule)) {
    return null;
  }

  const allDays = new Set([0, 1, 2, 3, 4, 5, 6]);

  if (/^(off|closed)$/i.test(rule)) {
    return { days: allDays, off: true, ranges: [] };
  }

  // Time-only rule applies to every day (e.g. "11:00-23:00").
  const directRanges = parseTimeRanges(rule);
  if (directRanges) {
    return { days: allDays, off: false, ranges: directRanges };
  }

  // Day selector followed by "off"/"closed" or time ranges.
  const firstSpace = rule.indexOf(' ');
  if (firstSpace === -1) return null;

  const dayPart = rule.slice(0, firstSpace).trim();
  const restPart = rule.slice(firstSpace + 1).trim();

  const days = expandDaySpec(dayPart);
  if (!days || days.size === 0) return null;

  if (/^(off|closed)$/i.test(restPart)) {
    return { days, off: true, ranges: [] };
  }

  const ranges = parseTimeRanges(restPart);
  if (!ranges) return null;

  return { days, off: false, ranges };
}

/**
 * Evaluate an OpenStreetMap `opening_hours` string at `now`.
 * Returns { status: 'open' | 'closed' | 'unknown', label: 'Open' | 'Closed' | null }.
 */
export function evaluateOpeningHours(openingHours, now = new Date()) {
  if (!openingHours || typeof openingHours !== 'string') {
    return { status: 'unknown', label: null };
  }

  const trimmed = openingHours.trim();
  if (!trimmed) return { status: 'unknown', label: null };

  if (trimmed === '24/7') {
    return { status: 'open', label: 'Open' };
  }

  const rawRules = trimmed.split(';').map((s) => s.trim()).filter(Boolean);
  if (rawRules.length === 0) return { status: 'unknown', label: null };

  const rules = [];
  for (const raw of rawRules) {
    const parsed = parseRule(raw);
    if (!parsed) {
      return { status: 'unknown', label: null };
    }
    rules.push(parsed);
  }

  const today = now.getDay();
  const yesterday = (today + 6) % 7;
  const minutesNow = now.getHours() * 60 + now.getMinutes();

  // Check rules matching today (later rules override earlier ones per OSM spec).
  let matchedToday = null;
  for (const rule of rules) {
    if (rule.days.has(today)) {
      matchedToday = rule;
    }
  }

  if (matchedToday && !matchedToday.off) {
    for (const r of matchedToday.ranges) {
      if (minutesNow >= r.start && minutesNow < r.end) {
        return { status: 'open', label: 'Open' };
      }
    }
  }

  // Also check yesterday's effective rule for overnight spans (e.g. Fr 18:00-02:00 checked Sat 01:00).
  let matchedYesterday = null;
  for (const rule of rules) {
    if (rule.days.has(yesterday)) {
      matchedYesterday = rule;
    }
  }

  if (matchedYesterday && !matchedYesterday.off) {
    const minutesSinceYesterday = minutesNow + 24 * 60;
    for (const r of matchedYesterday.ranges) {
      if (r.end > 24 * 60 && minutesSinceYesterday >= r.start && minutesSinceYesterday < r.end) {
        return { status: 'open', label: 'Open' };
      }
    }
  }

  return { status: 'closed', label: 'Closed' };
}
