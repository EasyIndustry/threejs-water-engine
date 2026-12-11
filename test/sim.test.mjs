import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWaterSim, MAX_K, pointInPolygon, maskFromPolygon, maskFromTriangles, gridFor } from '../src/index.js';

const caja = { min: [-100, -100], max: [100, 100] };
const pico = (s) => { let m = 0; for (const x of s.heights) m = Math.max(m, Math.abs(x)); return m; };

test('una gota se propaga, se apaga y nunca da NaN', () => {
  const s = createWaterSim({ bounds: caja, resolution: 64, damping: 0.01 });
  s.drop([0, 0], 5);
  const p0 = pico(s);
  for (let i = 0; i < 2000; i++) s.step(1 / 120);
  assert.ok(s.heights.every(Number.isFinite));
  assert.ok(pico(s) < p0 * 0.1, `pico ${pico(s)} vs ${p0}`);
});

test('la onda viaja: un rato después hay movimiento lejos del centro', () => {
  const s = createWaterSim({ bounds: caja, resolution: 64, damping: 0 });
  s.drop([0, 0], 5);
  assert.equal(s.height(60, 0), 0);
  for (let i = 0; i < 120; i++) s.step(1 / 120);
  assert.ok(Math.abs(s.height(60, 0)) > 1e-4);
});

test('estabilidad: speed fuera de rango es error; con speed 1 (k = 0.5) no explota', () => {
  assert.throws(() => createWaterSim({ bounds: caja, speed: 1.5 }), /speed/);
  assert.equal(MAX_K, 0.5);
  const s = createWaterSim({ bounds: caja, resolution: 48, speed: 1, damping: 0 });
  s.drop([10, -20], 3);
  for (let i = 0; i < 3000; i++) s.step(1 / 120);
  assert.ok(pico(s) < 10, `no crece sin límite: ${pico(s)}`);
});

test('simetría: una gota en el centro da alturas espejadas', () => {
  const s = createWaterSim({ bounds: caja, resolution: 65, damping: 0.002 });
  s.drop([0, 0], 2);
  for (let i = 0; i < 300; i++) s.step(1 / 120);
  for (const [x, z] of [[30, 10], [55, -40], [12, 77]]) {
    assert.ok(Math.abs(s.height(x, z) - s.height(-x, z)) < 1e-5);
    assert.ok(Math.abs(s.height(x, z) - s.height(x, -z)) < 1e-5);
  }
});

test('paredes: afuera de la máscara queda 0; la energía no se escapa', () => {
  const s = createWaterSim({ bounds: caja, resolution: 64, damping: 0, polygon: [[-100, -100], [0, -100], [0, 100], [-100, 100]] });
  s.drop([-50, 0], 4);
  for (let i = 0; i < 500; i++) s.step(1 / 120);
  for (let j = 0; j < s.nz; j++) for (let i = 0; i < s.nx; i++) if (!s.mask[j * s.nx + i]) assert.equal(s.heights[j * s.nx + i], 0);
  assert.ok(s.inside(-50, 0) && !s.inside(50, 0));
  s.drop([50, 0], 4);
  assert.equal(s.height(50, 0), 0, 'una gota afuera no hace nada');
});

test('height() bilineal: igual en los nodos, interpola en el medio; normal hacia arriba quieta', () => {
  const s = createWaterSim({ bounds: { min: [0, 0], max: [10, 10] }, resolution: 11 });
  s.heights[s.nx * 2 + 3] = 1;
  assert.equal(s.height(3, 2), 1);
  assert.ok(Math.abs(s.height(3.5, 2) - 0.5) < 1e-9);
  assert.ok(Math.abs(s.height(3.5, 2.5) - 0.25) < 1e-9);
  s.reset();
  assert.deepEqual(s.normal(5, 5), [-0, 1, -0]);
});

test('formas: polígono en L y la misma huella en triángulos cubren los mismos nodos', () => {
  const L = [[0, 0], [100, 0], [100, 40], [40, 40], [40, 100], [0, 100]];
  assert.ok(pointInPolygon([20, 80], L) && !pointInPolygon([80, 80], L));
  const b = { min: [-5, -5], max: [105, 105] };
  const { nx, nz } = gridFor(b, 56);
  const mp = maskFromPolygon(L, b, nx, nz);
  // la L en 4 triángulos
  const tris = [0, 0, 100, 0, 100, 40, 0, 0, 100, 40, 0, 40, 0, 40, 40, 40, 40, 100, 0, 40, 40, 100, 0, 100];
  const mt = maskFromTriangles(tris, b, nx, nz);
  let distintos = 0, agua = 0;
  for (let c = 0; c < mp.length; c++) { if (mp[c] !== mt[c]) distintos++; agua += mt[c]; }
  assert.ok(agua > 1000);
  assert.ok(distintos / agua < 0.03, `difieren solo en el borde: ${distintos}/${agua}`);
});

test('pasos fijos con tope: una pausa larga no hace miles de pasos', () => {
  const s = createWaterSim({ bounds: caja, resolution: 32, maxSubsteps: 8 });
  assert.equal(s.step(10), 8);
  assert.equal(s.step(1 / 240), 0);
  assert.equal(s.step(1 / 240), 1);
});

test('viento: ondas chicas al azar; set() valida', () => {
  const s = createWaterSim({ bounds: caja, resolution: 32, ambient: 50 });
  for (let i = 0; i < 60; i++) s.step(1 / 60);
  assert.ok(s.energy() > 0);
  assert.throws(() => s.set({ damping: 1 }), /damping/);
});
