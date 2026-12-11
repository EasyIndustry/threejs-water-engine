// La simulación: una grilla de alturas con la ecuación de onda (esquema explícito clásico,
// v += k·(Σ4 vecinos − 4h); v *= 1 − amortiguación; h += v) en pasos fijos. Las paredes (los nodos
// fuera de la máscara) reflejan: un vecino afuera cuenta como la altura del propio nodo (Neumann).
// Sin unidades propias: la caja va en la unidad de la escena y las alturas también.
//
// Puro: sin three ni DOM.
import { gridFor, maskFromPolygon, maskFromTriangles, boundsOf, boundsOfTriangles } from './shape.js';

/** El paso fijo de la simulación (s). */
export const STEP = 1 / 120;
/** Con k por encima de esto el esquema 2D explota. */
export const MAX_K = 0.5;

/**
 * @typedef {{
 *   bounds?: import('./shape.js').Bounds, polygon?: import('./shape.js').Vec2[], triangles?: ArrayLike<number>,
 *   resolution?: number, speed?: number, damping?: number, maxSubsteps?: number,
 *   ambient?: number, seed?: number,
 * }} WaterOptions
 *   polygon o triangles: la forma (la caja sale de ahí si no se pasa bounds); sin forma, toda la caja.
 *   speed: 0-1, qué tan rápido viajan las ondas (k = speed · MAX_K). damping: cuánto se apagan por paso.
 *   ambient: ondas chicas al azar por segundo (viento); 0 = quieta.
 */

/** @param {WaterOptions} [o] */
export function createWaterSim(o = {}) {
  const { resolution = 128, speed = 0.8, damping = 0.004, maxSubsteps = 8, ambient = 0, seed = 1 } = o;
  let bounds = o.bounds ?? (o.polygon ? boundsOf(o.polygon) : o.triangles ? boundsOfTriangles(o.triangles) : null);
  if (!bounds) throw new TypeError('createWaterSim va con bounds, polygon o triangles');
  const { nx, nz, dx, dz } = gridFor(bounds, resolution);
  const N = nx * nz;
  let h = new Float32Array(N), v = new Float32Array(N), h2 = new Float32Array(N);
  let mask = o.polygon ? maskFromPolygon(o.polygon, bounds, nx, nz) : o.triangles ? maskFromTriangles(o.triangles, bounds, nx, nz) : new Uint8Array(N).fill(1);
  let k = 0, amort = 0, viento = 0;
  let acumulado = 0;
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  function configurar(/** @type {{ speed?: number, damping?: number, ambient?: number }} */ c) {
    if (c.speed !== undefined) { if (!(c.speed > 0 && c.speed <= 1)) throw new RangeError('speed va de 0 (excluido) a 1'); k = c.speed * MAX_K; }
    if (c.damping !== undefined) { if (!(c.damping >= 0 && c.damping < 1)) throw new RangeError('damping va de 0 a 1 (excluido)'); amort = c.damping; }
    if (c.ambient !== undefined) { if (!(c.ambient >= 0)) throw new RangeError('ambient va >= 0'); viento = c.ambient; }
  }
  configurar({ speed, damping, ambient });

  /** Un paso fijo. */
  function paso() {
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const c = j * nx + i;
        if (!mask[c]) continue;
        const hc = h[c];
        const l = i > 0 && mask[c - 1] ? h[c - 1] : hc;
        const r = i < nx - 1 && mask[c + 1] ? h[c + 1] : hc;
        const u = j > 0 && mask[c - nx] ? h[c - nx] : hc;
        const d = j < nz - 1 && mask[c + nx] ? h[c + nx] : hc;
        let vc = (v[c] + k * (l + r + u + d - 4 * hc)) * (1 - amort);
        v[c] = vc;
        h2[c] = hc + vc;
      }
    }
    const t = h; h = h2; h2 = t;
    for (let c = 0; c < N; c++) if (!mask[c]) h[c] = 0;
  }

  /** Índice de nodo más cercano a un punto. @param {number} x @param {number} z */
  const nodo = (x, z) => [Math.round((x - bounds.min[0]) / dx), Math.round((z - bounds.min[1]) / dz)];

  const sim = {
    nx, nz, dx, dz,
    get bounds() { return structuredClone(bounds); },
    /** Las alturas crudas (nx × nz, fila por fila en z), para el adaptador. No las guardes: cambian de array. */
    get heights() { return h; },
    /** La máscara (1 agua, 0 afuera). */
    get mask() { return mask; },
    /** Cambia los ajustes (speed, damping, ambient). */
    set(/** @type {{ speed?: number, damping?: number, ambient?: number }} */ c) { configurar(c); return sim; },
    get settings() { return { speed: k / MAX_K, damping: amort, ambient: viento, resolution }; },
    /**
     * Una onda: una gota gaussiana en (x, z). strength en unidades de altura (negativa: hunde),
     * radius en unidades de la escena (por defecto, 3 celdas).
     * @param {[number, number]} p @param {number} [strength] @param {number} [radius]
     */
    drop(p, strength = 1, radius = 3 * Math.max(dx, dz)) {
      const [ci, cj] = nodo(p[0], p[1]);
      const ri = Math.ceil(radius / dx), rj = Math.ceil(radius / dz);
      for (let j = Math.max(0, cj - rj); j <= Math.min(nz - 1, cj + rj); j++) for (let i = Math.max(0, ci - ri); i <= Math.min(nx - 1, ci + ri); i++) {
        const c = j * nx + i;
        if (!mask[c]) continue;
        const ddx = bounds.min[0] + i * dx - p[0], ddz = bounds.min[1] + j * dz - p[1];
        const q = (ddx * ddx + ddz * ddz) / (radius * radius);
        if (q < 1) h[c] -= strength * Math.cos(q * Math.PI / 2) ** 2;
      }
      return sim;
    },
    /** Avanza dt segundos en pasos fijos (con tope, para no espiralar si la pestaña estuvo dormida). */
    step(/** @type {number} */ dt) {
      acumulado = Math.min(acumulado + Math.max(0, dt), maxSubsteps * STEP);
      if (viento > 0) {
        const n = viento * dt;
        for (let q = 0; q < Math.floor(n) + (rnd() < n % 1 ? 1 : 0); q++) {
          const x = bounds.min[0] + rnd() * (bounds.max[0] - bounds.min[0]), z = bounds.min[1] + rnd() * (bounds.max[1] - bounds.min[1]);
          sim.drop([x, z], (rnd() - 0.5) * 0.15 * Math.max(dx, dz), 2 * Math.max(dx, dz));
        }
      }
      let pasos = 0;
      while (acumulado >= STEP) { paso(); acumulado -= STEP; pasos++; }
      return pasos;
    },
    /** ¿(x, z) es agua? */
    inside(/** @type {number} */ x, /** @type {number} */ z) {
      const [i, j] = nodo(x, z);
      return i >= 0 && j >= 0 && i < nx && j < nz && mask[j * nx + i] === 1;
    },
    /** La altura del agua en (x, z) (bilineal; 0 afuera de la caja). */
    height(/** @type {number} */ x, /** @type {number} */ z) {
      const fx = (x - bounds.min[0]) / dx, fz = (z - bounds.min[1]) / dz;
      if (fx < 0 || fz < 0 || fx > nx - 1 || fz > nz - 1) return 0;
      const i = Math.min(nx - 2, Math.floor(fx)), j = Math.min(nz - 2, Math.floor(fz));
      const tx = fx - i, tz = fz - j, c = j * nx + i;
      return (h[c] * (1 - tx) + h[c + 1] * tx) * (1 - tz) + (h[c + nx] * (1 - tx) + h[c + nx + 1] * tx) * tz;
    },
    /** La normal de la superficie en (x, z): [nx, ny, nz] unitario, Y arriba. */
    normal(/** @type {number} */ x, /** @type {number} */ z) {
      const gx = (sim.height(x + dx, z) - sim.height(x - dx, z)) / (2 * dx);
      const gz = (sim.height(x, z + dz) - sim.height(x, z - dz)) / (2 * dz);
      const l = Math.hypot(gx, 1, gz);
      return [-gx / l, 1 / l, -gz / l];
    },
    /** La energía (Σ h² + v²): para saber si quedó quieta. */
    energy() { let e = 0; for (let c = 0; c < N; c++) e += h[c] * h[c] + v[c] * v[c]; return e; },
    /** Todo quieto. */
    reset() { h.fill(0); v.fill(0); h2.fill(0); acumulado = 0; return sim; },
    /** Cambia la forma (polígono o triángulos en la misma caja); resetea. */
    setShape(/** @type {{ polygon?: import('./shape.js').Vec2[], triangles?: ArrayLike<number> }} */ f) {
      mask = f.polygon ? maskFromPolygon(f.polygon, bounds, nx, nz) : f.triangles ? maskFromTriangles(f.triangles, bounds, nx, nz) : new Uint8Array(N).fill(1);
      return sim.reset();
    },
  };
  return sim;
}
