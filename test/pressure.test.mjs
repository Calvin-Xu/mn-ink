import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { getStroke } from '../vendor/perfect-freehand-1.2.2.min.mjs';

const ctx = vm.createContext({ INK_FREEHAND: { getStroke } });
for (const name of ['addon/web/shared.js', 'addon/src/30-store.js', 'addon/src/40-render.js', 'addon/src/50-ops.js']) {
  vm.runInContext(fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8'), ctx);
}

// Intersect the actual filled outline of a 200 pt line halfway along its
// length. Start and end caps would distort a bounding-box measurement.
function width(outline) {
  const ys = [];
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    if ((a[0] <= 100) !== (b[0] <= 100)) {
      ys.push(a[1] + (100 - a[0]) * (b[1] - a[1]) / (b[0] - a[0]));
    }
  }
  assert.equal(ys.length, 2);
  return Math.max(...ys) - Math.min(...ys);
}

const line = pressure => Array.from({ length: 101 }, (_, i) => [2 * i, 0, pressure]);
function measured(pressure, sensitivity, brush = 'fountain') {
  return width(getStroke(line(pressure), ctx.inkFreehandOptions(brush, 2.2, false, false, sensitivity, true)));
}

test('full fountain sensitivity makes light handwriting thin and retains variation at high force', () => {
  assert.ok(measured(0.8, 1) / measured(0.2, 1) > 3.6);
  assert.ok(measured(1, 1) - measured(0.75, 1) > 1);
  for (const pressure of [0.1, 0.3, 0.7, 0.9]) {
    assert.ok(Math.abs(measured(pressure, 0) - 2.2) < 1e-8);
  }
  for (const brush of ctx.INK_PEN_TYPES) {
    const widths = [0, 0.3, 0.6, 0.9, 1].map(sensitivity => measured(0.8, sensitivity, brush));
    assert.ok(widths.every((w, i) => i === 0 || w > widths[i - 1]), brush);
  }
  assert.ok(measured(0.9, 1, 'ballpoint') < measured(0.9, 1, 'fountain'));
  assert.equal(measured(0.9, 1, 'marker'), measured(0.1, 1, 'marker'));
});

test('committed, reopened and copied strokes retain the finished live outline', () => {
  const points = Array.from({ length: 101 }, (_, i) => [2 * i, 0, 0.1 + 0.008 * i]);
  const stroke = { tool: 'pen', b: 'fountain', ps: 1, linearPressure: true, k: 2, w: 1.1,
    pts: points.flatMap(([x, y, p]) => [x / 2, y / 2, p]) };
  const preview = getStroke(points, ctx.inkFreehandOptions('fountain', 2.2, false, true, 1, true));
  const copy = ctx.inkCopyStroke(JSON.parse(JSON.stringify(ctx.inkCleanStroke(stroke))));
  const restored = ctx.inkStrokeOutline(copy).map(([x, y]) => [2 * x, 2 * y]);
  assert.equal(JSON.stringify(restored), JSON.stringify(preview));
});

test('saved fountain strokes without a pressure model keep their original widths', () => {
  // These are the values a previous release stored for raw pressure 20%, 50%
  // and 80%, and the widths its renderer produced at nominal size 2.2 pt.
  for (const [encoded, expected] of [[0.36, 2.3983], [0.75, 4.0312], [0.96, 4.3785]]) {
    const stroke = { tool: 'pen', b: 'fountain', ps: 1, k: 1, w: 2.2, pts: line(encoded).flat() };
    const saved = ctx.inkCleanStroke(ctx.inkCopyStroke(stroke));
    assert.equal(saved.linearPressure, undefined);
    assert.ok(Math.abs(width(ctx.inkStrokeOutline(saved)) - expected) < 0.0001);
  }
});
