const EARTH_RADIUS_M = 6371000;

export function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

export function toDegrees(rad) {
  return (rad * 180) / Math.PI;
}

export function normalizeAngle(deg) {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

export function shortestAngleDelta(fromDeg, toDeg) {
  const from = normalizeAngle(fromDeg);
  const to = normalizeAngle(toDeg);
  let delta = to - from;
  if (delta > 180) delta -= 360;
  if (delta <= -180) delta += 360;
  return delta;
}

// Keeps an unwrapped rotation angle so CSS transforms don't spin backwards across 0°/360°.
export function stepContinuousAngle(currentContinuousDeg, targetDeg, factor = 0.18) {
  const delta = shortestAngleDelta(currentContinuousDeg, targetDeg);
  if (Math.abs(delta) < 0.05) {
    return currentContinuousDeg + delta;
  }
  return currentContinuousDeg + delta * factor;
}

export function haversineDistanceMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);

  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);

  const a = sinLat * sinLat + Math.cos(rLat1) * Math.cos(rLat2) * sinLon * sinLon;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

export function calculateBearing(lat1, lon1, lat2, lon2) {
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);
  const dLon = toRadians(lon2 - lon1);

  const y = Math.sin(dLon) * Math.cos(rLat2);
  const x =
    Math.cos(rLat1) * Math.sin(rLat2) -
    Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLon);

  return normalizeAngle(toDegrees(Math.atan2(y, x)));
}

export function bearingToCardinal(deg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const index = Math.round(normalizeAngle(deg) / 45) % 8;
  return dirs[index];
}

export function formatDistance(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) {
    if (meters < 20) return `${Math.max(1, Math.round(meters))} m`;
    return `${Math.round(meters / 5) * 5} m`;
  }
  if (meters < 10000) {
    return `${(Math.round(meters / 100) / 10).toFixed(1)} km`;
  }
  return `${Math.round(meters / 1000)} km`;
}

// ~4.8 km/h walking speed with a 1.25x street detour factor.
export function estimateWalkMinutes(straightLineMeters) {
  if (!Number.isFinite(straightLineMeters) || straightLineMeters < 0) return null;
  const walkingMeters = straightLineMeters * 1.25;
  return Math.max(1, Math.round(walkingMeters / 80));
}

export function sortPlacesByDistance(places, userLat, userLon) {
  return places
    .map((place) => ({
      ...place,
      distanceMeters: haversineDistanceMeters(userLat, userLon, place.lat, place.lon),
      bearingDeg: calculateBearing(userLat, userLon, place.lat, place.lon),
    }))
    .sort((a, b) => a.distanceMeters - b.distanceMeters);
}
