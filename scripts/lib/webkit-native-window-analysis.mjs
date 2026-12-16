import { decodePngRgba } from './png-rgba.mjs';

export function analyzeWebkitNativeWindow({ images, markers, witness, temporalWitnesses }) {
  const calibrated = decodePngRgba(images.calibration);

  function locate(color) {
    let x0 = calibrated.width;
    let y0 = calibrated.height;
    let x1 = -1;
    let y1 = -1;
    let count = 0;
    for (let y = 0; y < calibrated.height; y++) {
      for (let x = 0; x < calibrated.width; x++) {
        const i = (y * calibrated.width + x) * 4;
        if (color.some((c, j) => Math.abs(calibrated.rgba[i + j] - c) > 1)) continue;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
        count++;
      }
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (w < 8 || h < 8 || count < 0.85 * w * h) {
      throw new Error('Native screen calibration is not a solid marker');
    }
    return { x: x0, y: y0, w, h, count };
  }

  function calibrateMarkerGeometry(markersToCheck, boxes, viewport, screen) {
    // Use marker centers and independently verify shape and a third marker.
    const center = box => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
    const a = center(boxes[0]);
    const b = center(boxes[1]);
    const sx = (a.x - b.x) / (markersToCheck[0].x - markersToCheck[1].x);
    const sy = (a.y - b.y) / (markersToCheck[0].y - markersToCheck[1].y);
    const ox = a.x - (markersToCheck[0].x + markersToCheck[0].size / 2) * sx;
    const oy = a.y - (markersToCheck[0].y + markersToCheck[0].size / 2) * sy;
    if (![sx, sy, ox, oy].every(Number.isFinite) || sx < 0.8 || sy < 0.8 || sx > 4 || sy > 4 ||
        Math.abs(sx - sy) > 0.05 || ox < -1.5 || oy < -1.5 ||
        ox + viewport.width * sx > screen.width + 1.5 || oy + viewport.height * sy > screen.height + 1.5) {
      throw new Error('Native screen mapping invalid: ' + JSON.stringify({ boxes, sx, sy, ox, oy }));
    }
    for (let i = 0; i < markersToCheck.length; i++) {
      const marker = markersToCheck[i];
      const box = boxes[i];
      const c = center(box);
      const expectedW = marker.size * sx;
      const expectedH = marker.size * sy;
      if (box.w < 0.70 * expectedW || box.h < 0.70 * expectedH ||
          box.w > expectedW + 2 || box.h > expectedH + 2 ||
          box.count < 0.85 * box.w * box.h ||
          Math.abs(c.x - (ox + (marker.x + marker.size / 2) * sx)) > 2 ||
          Math.abs(c.y - (oy + (marker.y + marker.size / 2) * sy)) > 2) {
        throw new Error('Native screen marker geometry invalid: ' + JSON.stringify({ index: i, box, sx, sy, ox, oy }));
      }
    }
    return { sx, sy, ox, oy, boxes };
  }

  function inkCount(img, rect, transform, ink = witness.ink) {
    const { sx, sy, ox, oy } = transform;
    const left = Math.max(0, Math.floor(ox + rect.x * sx));
    const top = Math.max(0, Math.floor(oy + rect.y * sy));
    const right = Math.min(img.width, Math.ceil(ox + (rect.x + rect.w) * sx));
    const bottom = Math.min(img.height, Math.ceil(oy + (rect.y + rect.h) * sy));
    let matching = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = (y * img.width + x) * 4;
        if (img.rgba[i + 3] === 255 && ink.every((c, j) => Math.abs(img.rgba[i + j] - c) <= 24)) matching++;
      }
    }
    return matching;
  }

  function tileStats(img, rect, transform) {
    const { sx, sy, ox, oy } = transform;
    const left = Math.max(0, Math.floor(ox + rect.x * sx));
    const top = Math.max(0, Math.floor(oy + rect.y * sy));
    const right = Math.min(img.width, Math.ceil(ox + (rect.x + rect.w) * sx));
    const bottom = Math.min(img.height, Math.ceil(oy + (rect.y + rect.h) * sy));
    let n = 0;
    let sum = 0;
    let squares = 0;
    let nonopaque = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = (y * img.width + x) * 4;
        const gray = (img.rgba[i] + img.rgba[i + 1] + img.rgba[i + 2]) / 3;
        n++;
        sum += gray;
        squares += gray * gray;
        if (img.rgba[i + 3] !== 255) nonopaque++;
      }
    }
    return n ? { n, mean: sum / n, grayStd: Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)), nonopaque } : null;
  }

  function visibleInk(img, rect, transform, viewport) {
    if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > viewport.width ||
        rect.y + rect.h > viewport.height || rect.w <= 0 || rect.h <= 0) return null;
    return inkCount(img, rect, transform, viewport.ink);
  }

  const boxes = markers.map(marker => locate(marker.color));
  const { sx, sy, ox, oy } = calibrateMarkerGeometry(markers, boxes, witness, calibrated);
  const reports = {};
  const temporalReports = {};

  for (const [name, buffer] of Object.entries(images)) {
    if (name === 'calibration') continue;
    const img = decodePngRgba(buffer);
    const native = name.startsWith('real');
    const transform = native
      ? { sx, sy, ox, oy }
      : { sx: img.width / witness.width, sy: img.height / witness.height, ox: 0, oy: 0 };

    if (Object.hasOwn(temporalWitnesses, name)) {
      const currentWitness = temporalWitnesses[name];
      const comparableViewport = currentWitness.width === witness.width &&
        currentWitness.height === witness.height && currentWitness.dpr === witness.dpr;
      temporalReports[name] = {
        ...currentWitness,
        comparableViewport,
        prefixRect: currentWitness.prefix,
        suffixRect: currentWitness.suffix,
        prefix: comparableViewport ? visibleInk(img, currentWitness.prefix, transform, currentWitness) : null,
        suffix: comparableViewport ? visibleInk(img, currentWitness.suffix, transform, currentWitness) : null,
        tile: comparableViewport ? tileStats(img, { x: 0, y: 81, w: 180, h: 99 }, transform) : null,
      };
      continue;
    }

    let nonopaque = 0;
    for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] !== 255) nonopaque++;
    reports[name] = {
      width: img.width,
      height: img.height,
      nonopaque,
      prefix: inkCount(img, witness.prefix, transform),
      suffix: inkCount(img, witness.suffix, transform),
    };
  }

  const snapshot = reports.snapshot;
  const snapshotRestored = reports.snapshotRestored;
  const native = [reports.realBefore, reports.realAfter, reports.realRestored];
  const controls = native.every(value => value.suffix > 0) && snapshot.suffix > 0 && snapshotRestored.suffix > 0;
  const snapshotMissing = snapshot.nonopaque > 0 && snapshot.prefix === 0 &&
    snapshotRestored.nonopaque > 0 && snapshotRestored.prefix === 0;
  const disposition = !controls ? 'INCONCLUSIVE_CONTROL'
    : !snapshotMissing ? 'INCONCLUSIVE_HEADED_SNAPSHOT_DID_NOT_REPRODUCE'
      : native.every(value => value.prefix > 0) ? 'SNAPSHOT_PATH_ONLY_ON_HEADED_LINUX'
        : native.every(value => value.prefix === 0) ? 'NATIVE_WINDOW_ALSO_MISSING_PREFIX'
          : 'INCONCLUSIVE_NATIVE_INSTABILITY';
  const temporalScrollValid = Object.entries({
    realTemporalTop: 0,
    realTemporalScrolled: 180,
    realTemporalReturned: 0,
  }).every(([name, top]) => temporalReports[name]?.comparableViewport &&
    Math.abs(temporalReports[name].scrollY - top) < 1 && temporalReports[name].scrollX === 0);

  return {
    calibration: { sx, sy, ox, oy, boxes },
    reports,
    disposition,
    temporalScrollValid,
    temporalReports,
  };
}
