import { isAppleMobile, normalizeAngle } from './geo.js';

function getScreenOrientationAngle() {
  if (typeof window === 'undefined') return 0;
  if (window.screen?.orientation && typeof window.screen.orientation.angle === 'number') {
    return window.screen.orientation.angle;
  }
  if (typeof window.orientation === 'number') {
    return window.orientation;
  }
  return 0;
}

// iOS Safari requires DeviceOrientationEvent.requestPermission() inside a user tap.
// Modern Chromium also exposes requestPermission() (returning 'prompt'), but Android Chrome
// still delivers deviceorientationabsolute without a tap.
export function needsCompassPermissionPrompt(
  orientationEvent = typeof window !== 'undefined' ? window.DeviceOrientationEvent : undefined,
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0
) {
  return (
    typeof orientationEvent?.requestPermission === 'function' &&
    isAppleMobile(userAgent, maxTouchPoints)
  );
}

export function extractCompassHeading(event, screenAngle = getScreenOrientationAngle()) {
  if (!event) return null;

  // iOS Safari exposes magnetic heading directly.
  if (typeof event.webkitCompassHeading === 'number' && Number.isFinite(event.webkitCompassHeading)) {
    const accuracy =
      typeof event.webkitCompassAccuracy === 'number' ? event.webkitCompassAccuracy : null;
    const heading = normalizeAngle(event.webkitCompassHeading + screenAngle);
    return { heading, accuracy, source: 'compass' };
  }

  // Android absolute alpha runs counter-clockwise from North.
  if (event.absolute === true && typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
    const heading = normalizeAngle(360 - event.alpha + screenAngle);
    return { heading, accuracy: null, source: 'compass' };
  }

  return null;
}

export class CompassSensor {
  constructor({ onHeading, onStatus }) {
    this.onHeading = onHeading;
    this.onStatus = onStatus;
    this._listening = false;
    this._hasAbsoluteEvent = false;
    this._receivedMagnetometer = false;
    this._fallbackTimer = null;

    this._handleAbsolute = this._handleAbsolute.bind(this);
    this._handleOrientation = this._handleOrientation.bind(this);
  }

  // Must be called from a user gesture on iOS Safari.
  async start({ skipPermissionRequest = false } = {}) {
    if (this._listening) return { ok: true };

    if (typeof window === 'undefined' || typeof window.DeviceOrientationEvent === 'undefined') {
      this.onStatus?.({
        state: 'unsupported',
        message: 'No compass sensor on this device — showing North-up bearing.',
      });
      return { ok: false, reason: 'unsupported' };
    }

    if (
      !skipPermissionRequest &&
      typeof window.DeviceOrientationEvent.requestPermission === 'function'
    ) {
      try {
        const result = await window.DeviceOrientationEvent.requestPermission();
        if (result !== 'granted') {
          this.onStatus?.({
            state: 'denied',
            message: 'Compass permission denied — using North-up bearing.',
          });
          return { ok: false, reason: 'denied' };
        }
      } catch (err) {
        this.onStatus?.({
          state: 'denied',
          message: 'Compass permission blocked. Ensure HTTPS and tap again.',
        });
        return { ok: false, reason: 'error', error: err };
      }
    }

    this._listening = true;
    this._receivedMagnetometer = false;
    this._hasAbsoluteEvent = false;

    window.addEventListener('deviceorientationabsolute', this._handleAbsolute, true);
    window.addEventListener('deviceorientation', this._handleOrientation, true);

    clearTimeout(this._fallbackTimer);
    this._fallbackTimer = setTimeout(() => {
      if (!this._receivedMagnetometer && this._listening) {
        this.onStatus?.({
          state: 'no-signal',
          message: 'Waiting for compass (hold phone flat, or walk to use GPS heading).',
        });
      }
    }, 1800);

    return { ok: true };
  }

  stop() {
    if (!this._listening) return;
    this._listening = false;
    clearTimeout(this._fallbackTimer);
    window.removeEventListener('deviceorientationabsolute', this._handleAbsolute, true);
    window.removeEventListener('deviceorientation', this._handleOrientation, true);
  }

  _handleAbsolute(event) {
    const reading = extractCompassHeading(event);
    if (!reading) return;
    this._hasAbsoluteEvent = true;
    this._emitReading(reading);
  }

  _handleOrientation(event) {
    if (this._hasAbsoluteEvent) return;
    const reading = extractCompassHeading(event);
    if (!reading) return;
    this._emitReading(reading);
  }

  _emitReading(reading) {
    if (!this._receivedMagnetometer) {
      this._receivedMagnetometer = true;
      clearTimeout(this._fallbackTimer);
      this.onStatus?.({ state: 'active', message: null });
    }

    const needsCalibration =
      typeof reading.accuracy === 'number' && (reading.accuracy < 0 || reading.accuracy > 25);

    this.onHeading?.({
      heading: reading.heading,
      accuracy: reading.accuracy,
      source: reading.source,
      needsCalibration,
    });
  }
}
