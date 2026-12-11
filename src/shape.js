// La forma del agua: qué celdas de la grilla son agua. Desde un polígono en XZ (el contorno de la
// pileta) o desde triángulos en XZ (la huella de una malla proyectada desde arriba). Puro.

/** @typedef {[number, number]} Vec2 */
/** @typedef {{ min: Vec2, max: Vec2 }} Bounds  caja en XZ (unidades de la escena) */

/** ¿El punto está adentro del polígono? (par-impar; el polígono puede ser cóncavo). @param {Vec2} p @param {Vec2[]} poly */
export function pointInPolygon(p, poly) {
  let dentro = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) dentro = !dentro;
  }
  return dentro;
}

/** La caja de un conjunto de puntos, con un margen. @param {Vec2[]} pts @param {number} [margen] @returns {Bounds} */
export function boundsOf(pts, margen = 0) {
  const min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  for (const [x, z] of pts) { min[0] = Math.min(min[0], x); min[1] = Math.min(min[1], z); max[0] = Math.max(max[0], x); max[1] = Math.max(max[1], z); }
  return { min: [min[0] - margen, min[1] - margen], max: [max[0] + margen, max[1] + margen] };
}

/**
 * La grilla para una caja: nodos nx × nz, con `resolution` nodos sobre el lado más largo.
 * @param {Bounds} b @param {number} resolution
 */
export function gridFor(b, resolution) {
  const w = b.max[0] - b.min[0], d = b.max[1] - b.min[1];
  if (!(w > 0 && d > 0)) throw new RangeError('la caja del agua va con ancho y fondo > 0');
  if (!(Number.isInteger(resolution) && resolution >= 4 && resolution <= 1024)) throw new RangeError('resolution va un entero de 4 a 1024');
  const cell = Math.max(w, d) / (resolution - 1);
  const nx = Math.max(2, Math.round(w / cell) + 1), nz = Math.max(2, Math.round(d / cell) + 1);
  return { nx, nz, dx: w / (nx - 1), dz: d / (nz - 1) };
}

/** Máscara desde un polígono: 1 en los nodos adentro. */
export function maskFromPolygon(/** @type {Vec2[]} */ poly, /** @type {Bounds} */ b, /** @type {number} */ nx, /** @type {number} */ nz) {
  if (!Array.isArray(poly) || poly.length < 3) throw new TypeError('el polígono va con al menos 3 puntos [x, z]');
  const m = new Uint8Array(nx * nz);
  const dx = (b.max[0] - b.min[0]) / (nx - 1), dz = (b.max[1] - b.min[1]) / (nz - 1);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) m[j * nx + i] = pointInPolygon([b.min[0] + i * dx, b.min[1] + j * dz], poly) ? 1 : 0;
  return m;
}

/**
 * Máscara desde triángulos en XZ (la huella de una malla): 1 en los nodos que caen dentro de
 * algún triángulo. `tris` es una lista plana [ax, az, bx, bz, cx, cz, …].
 * @param {ArrayLike<number>} tris @param {Bounds} b @param {number} nx @param {number} nz
 */
export function maskFromTriangles(tris, b, nx, nz) {
  const m = new Uint8Array(nx * nz);
  const dx = (b.max[0] - b.min[0]) / (nx - 1), dz = (b.max[1] - b.min[1]) / (nz - 1);
  const eps = 1e-9;
  for (let t = 0; t + 5 < tris.length; t += 6) {
    const ax = tris[t], az = tris[t + 1], bx = tris[t + 2], bz = tris[t + 3], cx = tris[t + 4], cz = tris[t + 5];
    const area = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    if (Math.abs(area) < eps) continue;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - b.min[0]) / dx)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx, cx) - b.min[0]) / dx));
    const j0 = Math.max(0, Math.floor((Math.min(az, bz, cz) - b.min[1]) / dz)), j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz, cz) - b.min[1]) / dz));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = b.min[0] + i * dx, pz = b.min[1] + j * dz;
      const w0 = ((bx - px) * (cz - pz) - (bz - pz) * (cx - px)) / area;
      const w1 = ((cx - px) * (az - pz) - (cz - pz) * (ax - px)) / area;
      if (w0 >= -eps && w1 >= -eps && 1 - w0 - w1 >= -eps) m[j * nx + i] = 1;
    }
  }
  return m;
}

/** La caja de una lista plana de triángulos XZ. @param {ArrayLike<number>} tris @param {number} [margen] */
export function boundsOfTriangles(tris, margen = 0) {
  const pts = [];
  for (let k = 0; k + 1 < tris.length; k += 2) pts.push(/** @type {Vec2} */ ([tris[k], tris[k + 1]]));
  return boundsOf(pts, margen);
}
