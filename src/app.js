import {
  bearingToCardinal,
  buildMapsUrl,
  detectPreferredUnitSystem,
  estimateWalkMinutes,
  formatDistance,
  haversineDistanceMeters,
  normalizeAngle,
  sortPlacesByDistance,
  stepContinuousAngle,
} from './geo.js';
import { fetchNearbyPlaces, fetchPlaceDetails, filterPlaces } from './overpass.js';
import { evaluateOpeningHours } from './hours.js';
import { CompassSensor, needsCompassPermissionPrompt } from './compass.js';

const ARRIVAL_THRESHOLD_METERS = 25;
const REFETCH_DRIFT_METERS = 650;
const UNITS_STORAGE_KEY = 'pubcompass_units';

const DEMO_LOCATION = { lat: 51.5136, lon: -0.1365 };
const DEMO_PLACES = [
  {
    id: 'demo/1',
    name: 'The Crown & Two Chairmen',
    type: 'pub',
    lat: 51.51425,
    lon: -0.13385,
    openingHours: 'Mo-Sa 11:00-23:00; Su 12:00-22:30',
    address: '31-32 Dean Street, London',
    outdoorSeating: true,
  },
  {
    id: 'demo/2',
    name: 'The Dog and Duck',
    type: 'pub',
    lat: 51.5144,
    lon: -0.1322,
    openingHours: 'Mo-Sa 12:00-23:00; Su 12:00-22:30',
    address: '18 Bateman Street, London',
    outdoorSeating: false,
  },
  {
    id: 'demo/3',
    name: 'Bar Termini',
    type: 'bar',
    lat: 51.5133,
    lon: -0.1324,
    openingHours: 'Mo-Su 11:00-23:00',
    address: '7 Old Compton Street, London',
    outdoorSeating: false,
  },
  {
    id: 'demo/4',
    name: 'The Golden Lion Garden',
    type: 'biergarten',
    lat: 51.5122,
    lon: -0.1381,
    openingHours: 'Mo-Su 12:00-22:00',
    address: '51 Dean Street, London',
    outdoorSeating: true,
  },
  {
    id: 'demo/5',
    name: 'The Coach & Horses',
    type: 'pub',
    lat: 51.5134,
    lon: -0.1306,
    openingHours: 'Mo-Sa 11:00-23:00',
    address: '29 Greek Street, London',
    outdoorSeating: false,
  },
];

const TYPE_LABELS = {
  pub: 'Pub',
  bar: 'Bar',
  biergarten: 'Beer Garden',
};

function loadInitialUnitSystem() {
  try {
    const saved = window.localStorage.getItem(UNITS_STORAGE_KEY);
    if (saved === 'metric' || saved === 'imperial') return saved;
  } catch {
    // Ignore storage errors
  }
  return detectPreferredUnitSystem();
}

const isLocalDev =
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname === '[::1]' ||
    window.location.protocol === 'file:');

const hasDemoParam =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('demo');

const state = {
  demoMode: false,
  needsCompassTap: needsCompassPermissionPrompt(),
  unitSystem: loadInitialUnitSystem(),
  userPos: null,
  lastFetchPos: null,
  rawPlaces: [],
  filterMode: 'all',
  skippedIds: new Set(),
  phoneHeading: 0,
  headingSource: 'none',
  needsCalibration: false,
  loading: false,
  error: null,
  statusBanner: null,
  arrivedNotifiedIds: new Set(),
  displayRoseAngle: 0,
  displayNeedleAngle: 0,
  targetRoseAngle: 0,
  targetNeedleAngle: 0,
};

let geoWatchId = null;
let rafId = null;
let fetchInFlight = false;
let wakeLockSentinel = null;
let shareFeedbackTimer = null;

const detailsCache = new Map();

const els = {
  enableCompassBtn: document.getElementById('enable-compass-btn'),
  statusPill: document.getElementById('status-pill'),
  compassRose: document.getElementById('compass-rose'),
  pubNeedle: document.getElementById('pub-needle'),
  headingReadout: document.getElementById('heading-readout'),
  compassContainer: document.getElementById('compass-dial'),

  pubCard: document.getElementById('pub-card'),
  pubRank: document.getElementById('pub-rank'),
  pubOpenBadge: document.getElementById('pub-open-badge'),
  pubTypeBadge: document.getElementById('pub-type-badge'),
  pubName: document.getElementById('pub-name'),
  pubDistance: document.getElementById('pub-distance'),
  pubWalk: document.getElementById('pub-walk'),
  pubBearing: document.getElementById('pub-bearing'),
  pubMeta: document.getElementById('pub-meta'),
  pubHours: document.getElementById('pub-hours'),
  pubAddress: document.getElementById('pub-address'),
  arrivalBanner: document.getElementById('arrival-banner'),

  mapsLink: document.getElementById('maps-link'),
  shareBtn: document.getElementById('share-btn'),
  nextBtn: document.getElementById('next-btn'),
  resetSkippedBtn: document.getElementById('reset-skipped-btn'),
  refreshBtn: document.getElementById('refresh-btn'),
  filterAllBtn: document.getElementById('filter-all-btn'),
  filterPubBtn: document.getElementById('filter-pub-btn'),

  demoControls: document.getElementById('demo-controls'),
  demoHeadingSlider: document.getElementById('demo-heading-slider'),
  demoHeadingValue: document.getElementById('demo-heading-value'),
  exitDemoBtn: document.getElementById('exit-demo-btn'),
  demoBtn: document.getElementById('demo-btn'),
};

const compassSensor = new CompassSensor({
  onHeading: ({ heading, source, needsCalibration }) => {
    if (state.demoMode) return;
    state.needsCompassTap = false;
    state.phoneHeading = heading;
    state.headingSource = source;
    state.needsCalibration = needsCalibration;
    updateTargetAngles();
    renderStatus();
  },
  onStatus: ({ state: sensorState, message }) => {
    if (state.demoMode) return;
    if (sensorState === 'active') {
      state.needsCompassTap = false;
      state.statusBanner = null;
    } else if (message) {
      state.statusBanner = message;
    }
    renderStatus();
  },
});

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  if (wakeLockSentinel && !wakeLockSentinel.released) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
    });
  } catch {
    // Wake lock can fail on low battery or unsupported browsers; ignore silently.
  }
}

async function releaseWakeLock() {
  if (!wakeLockSentinel) return;
  try {
    await wakeLockSentinel.release();
  } catch {
    // Ignore
  } finally {
    wakeLockSentinel = null;
  }
}

function getFilteredSortedPlaces() {
  if (!state.userPos) return [];
  const filtered = filterPlaces(state.rawPlaces, {
    mode: state.filterMode,
    skippedIds: state.skippedIds,
  });
  return sortPlacesByDistance(filtered, state.userPos.lat, state.userPos.lon);
}

function getAllMatchingCount() {
  return filterPlaces(state.rawPlaces, {
    mode: state.filterMode,
    skippedIds: new Set(),
  }).length;
}

function getCurrentTargetPub() {
  const list = getFilteredSortedPlaces();
  return list[0] || null;
}

function ensurePlaceDetails(place) {
  if (!place || state.demoMode || place.openingHours) return;
  if (detailsCache.has(place.id)) return;

  detailsCache.set(place.id, null);
  fetchPlaceDetails(place)
    .then((details) => {
      detailsCache.set(place.id, details || false);
      if (!details) return;

      const idx = state.rawPlaces.findIndex((p) => p.id === place.id);
      if (idx === -1) return;

      const existing = state.rawPlaces[idx];
      state.rawPlaces[idx] = {
        ...existing,
        openingHours: existing.openingHours || details.openingHours,
        address: existing.address || details.address,
        outdoorSeating: existing.outdoorSeating || details.outdoorSeating,
        website: existing.website || details.website,
      };

      if (getCurrentTargetPub()?.id === place.id) {
        renderTargetPub();
      }
    })
    .catch(() => {
      detailsCache.set(place.id, false);
    });
}

function updateTargetAngles() {
  const target = getCurrentTargetPub();
  const hasLiveHeading =
    state.headingSource === 'compass' ||
    state.headingSource === 'gps' ||
    state.headingSource === 'simulated';

  const heading = hasLiveHeading ? state.phoneHeading : 0;

  state.targetRoseAngle = normalizeAngle(-heading);
  state.targetNeedleAngle = target ? normalizeAngle(target.bearingDeg - heading) : 0;
}

function renderStatus() {
  const showCompassPrompt = !state.demoMode && state.needsCompassTap && !state.error;
  els.enableCompassBtn.hidden = !showCompassPrompt;
  els.statusPill.hidden = showCompassPrompt;
  els.compassContainer.classList.toggle('needs-tap', showCompassPrompt);

  if (showCompassPrompt) return;

  let text = '';
  let tone = 'neutral';

  if (state.demoMode) {
    text = 'Demo Mode · Soho, London';
    tone = 'demo';
  } else if (state.loading) {
    text = state.statusBanner || 'Finding nearby pubs…';
    tone = 'loading';
  } else if (state.error) {
    text = state.error;
    tone = 'error';
  } else if (state.needsCalibration) {
    text = 'Wave phone in a figure-8 to calibrate compass';
    tone = 'warn';
  } else if (state.statusBanner) {
    text = state.statusBanner;
    tone = 'warn';
  } else if (state.headingSource === 'compass') {
    const acc = state.userPos?.accuracy ? ` · GPS ±${Math.round(state.userPos.accuracy)}m` : '';
    text = `Live Compass${acc}`;
    tone = 'ok';
  } else if (state.headingSource === 'gps') {
    text = 'Orienting via walking direction';
    tone = 'ok';
  } else if (state.userPos) {
    text = 'North-up mode (no compass sensor)';
    tone = 'warn';
  } else {
    text = 'Acquiring GPS lock…';
    tone = 'loading';
  }

  els.statusPill.textContent = text;
  els.statusPill.dataset.tone = tone;
}

function renderFilterCounts() {
  const allCount = state.rawPlaces.length;
  const pubCount = state.rawPlaces.filter((p) => p.type === 'pub').length;

  els.filterAllBtn.textContent = allCount > 0 ? `Pubs & Bars (${allCount})` : 'Pubs & Bars';
  els.filterPubBtn.textContent = pubCount > 0 ? `Pubs Only (${pubCount})` : 'Pubs Only';

  els.filterAllBtn.classList.toggle('active', state.filterMode === 'all');
  els.filterPubBtn.classList.toggle('active', state.filterMode === 'pub');
  els.filterAllBtn.setAttribute('aria-pressed', String(state.filterMode === 'all'));
  els.filterPubBtn.setAttribute('aria-pressed', String(state.filterMode === 'pub'));
}

function renderTargetPub() {
  const sorted = getFilteredSortedPlaces();
  const totalMatching = getAllMatchingCount();
  const skippedCount = totalMatching - sorted.length;
  const target = sorted[0] || null;

  renderFilterCounts();
  updateTargetAngles();

  els.resetSkippedBtn.hidden = skippedCount === 0;
  els.demoControls.hidden = !state.demoMode;
  els.demoBtn.hidden = state.demoMode || !(isLocalDev || hasDemoParam);

  if (!target) {
    els.pubRank.textContent = '';
    els.pubOpenBadge.hidden = true;
    els.pubTypeBadge.hidden = true;
    els.arrivalBanner.hidden = true;
    els.pubMeta.hidden = true;
    els.mapsLink.hidden = true;
    els.shareBtn.hidden = true;
    els.nextBtn.disabled = true;
    els.compassContainer.classList.remove('arrived');

    if (state.loading) {
      els.pubName.textContent = 'Finding nearby pubs…';
      els.pubDistance.textContent = '—';
      els.pubWalk.textContent = '';
      els.pubBearing.textContent = '';
    } else if (skippedCount > 0) {
      els.pubName.textContent = 'No more nearby places.';
      els.pubDistance.textContent = '—';
      els.pubWalk.textContent = 'Tap Reset to start from the closest again.';
      els.pubBearing.textContent = '';
    } else if (state.error) {
      els.pubName.textContent = 'Could not load pubs';
      els.pubDistance.textContent = '—';
      els.pubWalk.textContent = 'Tap Refresh to retry.';
      els.pubBearing.textContent = '';
    } else if (state.userPos) {
      els.pubName.textContent =
        state.filterMode === 'pub'
          ? 'No strict pubs nearby — try Pubs & Bars'
          : 'No pubs or bars found within 15 km';
      els.pubDistance.textContent = '—';
      els.pubWalk.textContent = '';
      els.pubBearing.textContent = '';
    } else {
      els.pubName.textContent = 'Waiting for your location…';
      els.pubDistance.textContent = '—';
      els.pubWalk.textContent = '';
      els.pubBearing.textContent = '';
    }
    return;
  }

  ensurePlaceDetails(target);

  const rankIndex = skippedCount + 1;
  els.pubRank.textContent = `#${rankIndex} of ${totalMatching} nearby`;

  const openState = evaluateOpeningHours(target.openingHours);
  if (openState.status === 'open' || openState.status === 'closed') {
    els.pubOpenBadge.hidden = false;
    els.pubOpenBadge.textContent = openState.label;
    els.pubOpenBadge.dataset.status = openState.status;
  } else {
    els.pubOpenBadge.hidden = true;
  }

  els.pubTypeBadge.hidden = false;
  els.pubTypeBadge.textContent = TYPE_LABELS[target.type] || 'Pub';
  els.pubTypeBadge.dataset.type = target.type;

  els.pubName.textContent = target.name;
  els.pubDistance.textContent = formatDistance(target.distanceMeters, state.unitSystem);

  const mins = estimateWalkMinutes(target.distanceMeters);
  els.pubWalk.textContent = mins ? `~${mins} min walk` : '';

  const cardinal = bearingToCardinal(target.bearingDeg);
  els.pubBearing.textContent = `${Math.round(target.bearingDeg)}° ${cardinal}`;

  const hasHours = Boolean(target.openingHours);
  const hasAddress = Boolean(target.address);
  els.pubMeta.hidden = !hasHours && !hasAddress;
  els.pubHours.hidden = !hasHours;
  els.pubAddress.hidden = !hasAddress;
  if (hasHours) els.pubHours.textContent = `Hours: ${target.openingHours}`;
  if (hasAddress) els.pubAddress.textContent = target.address;

  els.mapsLink.hidden = false;
  els.mapsLink.href = buildMapsUrl(target);
  els.shareBtn.hidden = false;

  els.nextBtn.disabled = sorted.length <= 1;

  const arrived = target.distanceMeters <= ARRIVAL_THRESHOLD_METERS;
  els.arrivalBanner.hidden = !arrived;
  els.compassContainer.classList.toggle('arrived', arrived);
  if (arrived && !state.arrivedNotifiedIds.has(target.id)) {
    state.arrivedNotifiedIds.add(target.id);
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function' &&
      (!navigator.userActivation || navigator.userActivation.hasBeenActive)
    ) {
      navigator.vibrate([90, 50, 120]);
    }
  }
}

function animationTick() {
  state.displayRoseAngle = stepContinuousAngle(state.displayRoseAngle, state.targetRoseAngle, 0.16);
  state.displayNeedleAngle = stepContinuousAngle(
    state.displayNeedleAngle,
    state.targetNeedleAngle,
    0.2
  );

  els.compassRose.style.transform = `rotate(${state.displayRoseAngle.toFixed(2)}deg)`;
  els.pubNeedle.style.transform = `rotate(${state.displayNeedleAngle.toFixed(2)}deg)`;

  if (
    state.headingSource === 'compass' ||
    state.headingSource === 'gps' ||
    state.headingSource === 'simulated'
  ) {
    const h = Math.round(normalizeAngle(state.phoneHeading));
    els.headingReadout.textContent = `${String(h).padStart(3, '0')}° ${bearingToCardinal(h)}`;
  } else {
    els.headingReadout.textContent = 'NORTH UP';
  }

  rafId = window.requestAnimationFrame(animationTick);
}

function startAnimationLoop() {
  if (rafId !== null) return;
  rafId = window.requestAnimationFrame(animationTick);
}

async function loadPlacesForCurrentPosition({ forceRefresh = false } = {}) {
  if (!state.userPos || state.demoMode || fetchInFlight) return;
  fetchInFlight = true;
  state.loading = true;
  state.error = null;
  els.refreshBtn.disabled = true;
  renderStatus();
  renderTargetPub();

  try {
    const result = await fetchNearbyPlaces(state.userPos.lat, state.userPos.lon, {
      forceRefresh,
      onStatus: (msg) => {
        state.statusBanner = msg;
        renderStatus();
      },
    });
    state.rawPlaces = result.places;
    state.lastFetchPos = { lat: state.userPos.lat, lon: state.userPos.lon };
    state.statusBanner = null;
  } catch (err) {
    state.error = err?.message || 'Could not reach OpenStreetMap.';
  } finally {
    fetchInFlight = false;
    state.loading = false;
    els.refreshBtn.disabled = false;
    renderStatus();
    renderTargetPub();
  }
}

function handleGeoSuccess(position) {
  if (state.demoMode) return;
  const { latitude, longitude, accuracy, heading, speed } = position.coords;
  state.userPos = { lat: latitude, lon: longitude, accuracy };
  state.error = null;

  if (
    state.headingSource !== 'compass' &&
    typeof heading === 'number' &&
    Number.isFinite(heading) &&
    typeof speed === 'number' &&
    speed >= 0.8
  ) {
    state.phoneHeading = normalizeAngle(heading);
    state.headingSource = 'gps';
  }

  renderStatus();
  renderTargetPub();

  const shouldFetch =
    !state.lastFetchPos ||
    haversineDistanceMeters(
      latitude,
      longitude,
      state.lastFetchPos.lat,
      state.lastFetchPos.lon
    ) > REFETCH_DRIFT_METERS;

  if (shouldFetch) {
    loadPlacesForCurrentPosition({ forceRefresh: false });
  }
}

function handleGeoError(err) {
  if (state.demoMode) return;
  const messages = {
    1: 'Location permission denied. Enable GPS for this site to find pubs.',
    2: 'Location unavailable. Step near a window or outside.',
    3: 'GPS timed out — retrying…',
  };
  state.error = messages[err.code] || 'Could not get your location.';
  renderStatus();
  renderTargetPub();
}

async function handleEnableCompassTap() {
  if (state.demoMode || !state.needsCompassTap) return;
  const res = await compassSensor.start();
  requestWakeLock();
  if (res.ok || res.reason === 'denied' || res.reason === 'unsupported') {
    state.needsCompassTap = false;
    renderStatus();
  }
}

function startLiveCompass() {
  state.demoMode = false;
  state.error = null;
  state.skippedIds.clear();
  state.needsCompassTap = needsCompassPermissionPrompt();
  startAnimationLoop();

  if (window.location.protocol !== 'https:' && !isLocalDev) {
    state.error = 'Phones require HTTPS for GPS and compass access.';
    renderStatus();
    renderTargetPub();
    return;
  }

  // On Android/desktop, attach compass listeners immediately; on iOS wait for a tap.
  if (!state.needsCompassTap) {
    compassSensor.start({ skipPermissionRequest: true });
  }
  requestWakeLock();

  if (!('geolocation' in navigator)) {
    state.error = 'Geolocation is not supported in this browser.';
    renderStatus();
    renderTargetPub();
    return;
  }

  renderStatus();
  renderTargetPub();

  if (geoWatchId !== null) {
    navigator.geolocation.clearWatch(geoWatchId);
  }
  geoWatchId = navigator.geolocation.watchPosition(handleGeoSuccess, handleGeoError, {
    enableHighAccuracy: true,
    maximumAge: 4000,
    timeout: 15000,
  });
}

function startDemoMode() {
  compassSensor.stop();
  releaseWakeLock();
  if (geoWatchId !== null) {
    navigator.geolocation.clearWatch(geoWatchId);
    geoWatchId = null;
  }

  state.demoMode = true;
  state.needsCompassTap = false;
  state.error = null;
  state.loading = false;
  state.skippedIds.clear();
  state.userPos = { ...DEMO_LOCATION, accuracy: 8 };
  state.rawPlaces = DEMO_PLACES;
  state.phoneHeading = Number(els.demoHeadingSlider.value) || 0;
  state.headingSource = 'simulated';
  state.needsCalibration = false;
  state.statusBanner = null;

  startAnimationLoop();
  renderStatus();
  renderTargetPub();
}

async function shareCurrentPub() {
  const target = getCurrentTargetPub();
  if (!target) return;

  const url = buildMapsUrl(target);
  const dist = formatDistance(target.distanceMeters, state.unitSystem);
  const text = `${target.name} (${dist} away)`;

  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: target.name, text, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(`${text} — ${url}`);
      els.shareBtn.textContent = 'Copied';
      clearTimeout(shareFeedbackTimer);
      shareFeedbackTimer = setTimeout(() => {
        els.shareBtn.textContent = 'Share';
      }, 1500);
    } catch {
      // Clipboard unavailable
    }
  }
}

els.enableCompassBtn.addEventListener('click', handleEnableCompassTap);
els.compassContainer.addEventListener('click', handleEnableCompassTap);
els.demoBtn.addEventListener('click', startDemoMode);
els.shareBtn.addEventListener('click', shareCurrentPub);

els.pubDistance.addEventListener('click', () => {
  state.unitSystem = state.unitSystem === 'metric' ? 'imperial' : 'metric';
  try {
    window.localStorage.setItem(UNITS_STORAGE_KEY, state.unitSystem);
  } catch {
    // Ignore storage errors
  }
  renderTargetPub();
});

els.nextBtn.addEventListener('click', () => {
  const current = getCurrentTargetPub();
  if (!current) return;
  state.skippedIds.add(current.id);
  renderTargetPub();
});

els.resetSkippedBtn.addEventListener('click', () => {
  state.skippedIds.clear();
  renderTargetPub();
});

els.refreshBtn.addEventListener('click', () => {
  if (state.demoMode) {
    state.skippedIds.clear();
    renderTargetPub();
    return;
  }
  loadPlacesForCurrentPosition({ forceRefresh: true });
});

els.filterAllBtn.addEventListener('click', () => {
  state.filterMode = 'all';
  renderTargetPub();
});

els.filterPubBtn.addEventListener('click', () => {
  state.filterMode = 'pub';
  renderTargetPub();
});

els.demoHeadingSlider.addEventListener('input', (e) => {
  const deg = Number(e.target.value);
  state.phoneHeading = deg;
  els.demoHeadingValue.textContent = `${deg}° ${bearingToCardinal(deg)}`;
  updateTargetAngles();
});

els.exitDemoBtn.addEventListener('click', () => {
  startLiveCompass();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !state.demoMode) {
    requestWakeLock();
  }
});

// Clear any previously installed v1/v2 service worker caches so users always get fresh code.
if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
  window.addEventListener('load', async () => {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      if (regs.length === 0) return;
      await Promise.all(regs.map((r) => r.unregister()));
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // Ignore cleanup errors
    }
  });
}

if (hasDemoParam) {
  startDemoMode();
} else {
  startLiveCompass();
}
