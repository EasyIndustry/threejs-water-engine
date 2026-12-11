import test from 'node:test';
import assert from 'node:assert/strict';
import { packField, poolFrame, roundedRectPolygon, schlick, sunDirection, clampSun, refractedSun, pointInPolygon } from '../src/index.js';

test('packField: agua plana da normal vertical y respeta la máscara', () => {
  const nx = 4, nz = 3, h = new Float32Array(nx * nz), m = new Uint8Array(nx * nz).fill(1);
  m[0] = 0;
  const f = packField(h, m, nx, nz, 1, 1);
  assert.equal(f.length, nx * nz * 4);
  for (let c = 0; c < nx * nz; c++) { assert.ok(f[c * 4 + 2] === 0 && f[c * 4 + 3] === 0); }
  assert.equal(f[1], 0); assert.equal(f[5], 1);
});

test('packField: una rampa en x inclina la normal hacia -x', () => {
  const nx = 5, nz = 5, h = new Float32Array(nx * nz), m = new Uint8Array(nx * nz).fill(1);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) h[j * nx + i] = i * 0.5; // pendiente 0,5 con dx = 1
  const f = packField(h, m, nx, nz, 1, 1);
  const c = 2 * nx + 2;
  assert.ok(Math.abs(f[c * 4 + 2] - -0.5 / Math.hypot(0.5, 1)) < 1e-6);
  assert.ok(f[c * 4 + 3] === 0);
  // un vecino fuera de la máscara cuenta como el propio nodo (no inventa pendiente)
  m[c + 1] = 0;
  const g = packField(h, m, nx, nz, 1, 1);
  assert.ok(Math.abs(g[c * 4 + 2] - -0.25 / Math.hypot(0.25, 1)) < 1e-6);
});

test('poolFrame: escala uniforme por el lado más largo', () => {
  const p = poolFrame({ bounds: { min: [-425, -370], max: [425, 370] }, level: -15, depth: 135, radius: 100, rim: 15 });
  assert.deepEqual(p.center, [0, -15, 0]);
  assert.equal(p.scale, 425);
  assert.deepEqual(p.half, [1, 370 / 425]);
  assert.ok(Math.abs(p.depth - 135 / 425) < 1e-12);
  assert.ok(Math.abs(p.radius - 100 / 425) < 1e-12);
  assert.throws(() => poolFrame({ bounds: { min: [0, 0], max: [0, 1] }, level: 0, depth: 1 }));
});

test('roundedRectPolygon: caja con r = 0 y redondeada adentro de la caja', () => {
  const b = { min: [0, 0], max: [10, 6] };
  assert.equal(roundedRectPolygon(b, 0).length, 4);
  const p = roundedRectPolygon(b, 2, 6);
  assert.equal(p.length, 4 * 7);
  for (const [x, z] of p) assert.ok(x >= -1e-9 && x <= 10 + 1e-9 && z >= -1e-9 && z <= 6 + 1e-9);
  assert.ok(pointInPolygon([5, 3], p));
  assert.ok(!pointInPolygon([0.1, 0.1], p)); // la esquina queda afuera
  // antihorario visto desde +Y: área con signo (x, z) positiva
  let a = 0; for (let i = 0; i < p.length; i++) { const [x1, z1] = p[i], [x2, z2] = p[(i + 1) % p.length]; a += x1 * z2 - x2 * z1; }
  assert.ok(a > 0);
  // el radio se limita a la mitad del lado corto (sin puntos repetidos)
  const q = roundedRectPolygon(b, 50, 4);
  for (let i = 0; i < q.length; i++) { const r = q[(i + 1) % q.length]; assert.ok(Math.hypot(q[i][0] - r[0], q[i][1] - r[1]) > 1e-9); }
});

test('schlick: 1 rasante, f0 de frente', () => {
  assert.equal(schlick(1, 0.02), 0.02);
  assert.equal(schlick(0, 0.02), 1);
  assert.ok(schlick(0.5, 0.25, 3) > 0.25);
});

test('sol: dirección unitaria con piso de elevación', () => {
  const d = sunDirection(45, 0);
  assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-12);
  assert.ok(Math.abs(d[1] - Math.SQRT1_2) < 1e-12);
  assert.ok(Math.abs(sunDirection(-10, 90)[1] - Math.sin(5 * Math.PI / 180)) < 1e-12);
  const c = clampSun([1, -1, 0]);
  assert.ok(Math.abs(Math.hypot(...c) - 1) < 1e-12 && c[1] > 0);
  assert.deepEqual(clampSun([0, 2, 0]), [0, 1, 0]);
});

test('refractedSun: Snell con el agua plana', () => {
  const s = sunDirection(30, 0); // 60° desde la vertical
  const r = refractedSun(s);
  assert.ok(Math.abs(Math.hypot(...r) - 1) < 1e-9);
  assert.ok(r[1] < 0 && r[0] < 0);
  const sinT = Math.hypot(r[0], r[2]);
  assert.ok(Math.abs(sinT - Math.sin(Math.PI / 3) / 1.333) < 1e-9);
  assert.deepEqual(refractedSun([0, 1, 0]).map((v) => Math.abs(v)), [0, 1, 0]);
});
