// Cuentas puras para el modo realista (adapters/realistic.js): empaquetar las alturas con sus
// normales para la GPU, el marco normalizado de la pileta, el contorno de una caja redondeada,
// Fresnel (Schlick) y la dirección del sol. Sin three ni DOM.

/** Índices de refracción. */
export const IOR_AIR = 1;
export const IOR_WATER = 1.333;

/**
 * Empaqueta la grilla para una textura RGBA: (altura, máscara, normal.x, normal.z) por nodo. La
 * normal sale por diferencias centrales; un vecino fuera de la máscara cuenta como el propio nodo
 * (igual que la simulación), así el borde no inventa pendientes.
 * @param {ArrayLike<number>} h alturas (nx × nz) @param {ArrayLike<number>} mask 1 agua, 0 afuera
 * @param {number} nx @param {number} nz @param {number} dx @param {number} dz
 * @param {Float32Array} [out] de largo 4·nx·nz
 */
export function packField(h, mask, nx, nz, dx, dz, out = new Float32Array(nx * nz * 4)) {
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i, hc = h[c], o = c * 4;
    const l = i > 0 && mask[c - 1] ? h[c - 1] : hc, r = i < nx - 1 && mask[c + 1] ? h[c + 1] : hc;
    const u = j > 0 && mask[c - nx] ? h[c - nx] : hc, d = j < nz - 1 && mask[c + nx] ? h[c + nx] : hc;
    const gx = (r - l) / (2 * dx), gz = (d - u) / (2 * dz), len = Math.hypot(gx, 1, gz);
    out[o] = hc; out[o + 1] = mask[c] ? 1 : 0; out[o + 2] = -gx / len; out[o + 3] = -gz / len;
  }
  return out;
}

/**
 * El marco de la pileta para los shaders: todo se lleva a un espacio donde el agua quieta está en
 * y = 0 y el lado más largo mide 2 (escala uniforme: no deforma los ángulos de refracción). Así
 * las constantes del original (pensado para una pileta de ~2 × 1 × 2) siguen valiendo para una
 * pileta en cm.
 * @param {{ bounds: import('./shape.js').Bounds, level: number, depth: number, radius?: number, rim?: number }} o
 *   bounds: la caja XZ de la pileta; depth: profundidad bajo el nivel; radius: radio de las esquinas;
 *   rim: cuánto sube la pared por encima del agua.
 */
export function poolFrame({ bounds, level, depth, radius = 0, rim = depth / 10 }) {
  const hx = (bounds.max[0] - bounds.min[0]) / 2, hz = (bounds.max[1] - bounds.min[1]) / 2;
  if (!(hx > 0 && hz > 0)) throw new RangeError('la pileta va con ancho y fondo > 0');
  if (!(depth > 0)) throw new RangeError('depth va > 0');
  const scale = Math.max(hx, hz);
  const r = Math.min(Math.max(0, radius), hx, hz);
  return {
    center: [bounds.min[0] + hx, level, bounds.min[1] + hz],
    scale,
    half: [hx / scale, hz / scale],
    depth: depth / scale,
    radius: r / scale,
    rim: Math.max(0, rim) / scale,
  };
}

/**
 * El contorno de una caja redondeada en XZ (para la máscara de la simulación y la geometría de la
 * pileta), en sentido antihorario visto desde arriba (+Y).
 * @param {import('./shape.js').Bounds} b @param {number} radius @param {number} [segments] por esquina
 * @returns {import('./shape.js').Vec2[]}
 */
export function roundedRectPolygon(b, radius, segments = 8) {
  const hx = (b.max[0] - b.min[0]) / 2, hz = (b.max[1] - b.min[1]) / 2;
  const r = Math.min(Math.max(0, radius), hx, hz);
  const cx = b.min[0] + hx, cz = b.min[1] + hz;
  if (r === 0) return [[b.min[0], b.min[1]], [b.max[0], b.min[1]], [b.max[0], b.max[1]], [b.min[0], b.max[1]]];
  /** @type {import('./shape.js').Vec2[]} */ const pts = [];
  // esquinas: (+x,-z) → (+x,+z) → (-x,+z) → (-x,-z), ángulo en el plano (x, z)
  const esquinas = [[1, -1, -Math.PI / 2], [1, 1, 0], [-1, 1, Math.PI / 2], [-1, -1, Math.PI]];
  for (const [sx, sz, a0] of esquinas) {
    const ox = cx + sx * (hx - r), oz = cz + sz * (hz - r);
    for (let k = 0; k <= segments; k++) {
      const a = a0 + (k / segments) * (Math.PI / 2);
      pts.push([ox + r * Math.cos(a), oz + r * Math.sin(a)]);
    }
  }
  // sacar puntos repetidos (cuando r llega a la mitad de un lado)
  return pts.filter((p, i) => { const q = pts[(i + pts.length - 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9; });
}

/**
 * Fresnel de Schlick: qué fracción se refleja según el coseno entre la vista y la normal.
 * f0 = ((n1 − n2)/(n1 + n2))² ≈ 0,02 aire-agua; el original usa 0,25 y potencia 3 (más reflejo).
 * @param {number} cos @param {number} [f0] @param {number} [power]
 */
export function schlick(cos, f0 = 0.02, power = 5) {
  return f0 + (1 - f0) * Math.pow(1 - Math.min(1, Math.max(0, cos)), power);
}

/**
 * La dirección hacia el sol (unitaria, Y arriba) desde elevación y azimut en grados. El azimut se
 * mide desde +X hacia +Z. La elevación se limita a `min` grados: con el sol rasante la luz
 * refractada queda casi horizontal y las cáusticas se rompen.
 * @param {number} elevation @param {number} azimuth @param {number} [min]
 * @returns {[number, number, number]}
 */
export function sunDirection(elevation, azimuth, min = 5) {
  const e = (Math.max(min, Math.min(90, elevation)) * Math.PI) / 180, a = (azimuth * Math.PI) / 180;
  return [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)];
}

/**
 * Normaliza una dirección de sol y le pone un piso de elevación (ver sunDirection).
 * @param {ArrayLike<number>} d @param {number} [min] grados
 * @returns {[number, number, number]}
 */
export function clampSun(d, min = 5) {
  const l = Math.hypot(d[0], d[1], d[2]);
  if (!(l > 0)) return [0, 1, 0];
  let x = d[0] / l, y = d[1] / l, z = d[2] / l;
  const sMin = Math.sin((min * Math.PI) / 180);
  if (y < sMin) {
    const hor = Math.hypot(x, z);
    const c = Math.cos((min * Math.PI) / 180);
    if (hor > 0) { x = (x / hor) * c; z = (z / hor) * c; } else { x = c; z = 0; }
    y = sMin;
  }
  return [x, y, z];
}

/**
 * La dirección de la luz del sol al entrar al agua plana (Snell), apuntando hacia abajo.
 * @param {ArrayLike<number>} toSun unitaria, hacia el sol
 * @returns {[number, number, number]}
 */
export function refractedSun(toSun) {
  const eta = IOR_AIR / IOR_WATER;
  const ix = -toSun[0], iy = -toSun[1], iz = -toSun[2]; // incidente (hacia abajo)
  const cosi = -iy; // N = (0, 1, 0)
  const k = 1 - eta * eta * (1 - cosi * cosi);
  if (k < 0) return [0, -1, 0];
  const a = eta * cosi - Math.sqrt(k);
  return [eta * ix, eta * iy + a, eta * iz];
}
