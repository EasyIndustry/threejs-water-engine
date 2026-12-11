// Modo realista del agua: la superficie con reflejo y refracción trazando rayos contra la pileta
// (caja o caja redondeada), mezcla Fresnel (Schlick), color del agua según el camino recorrido,
// cielo (degradé o cubemap) con el sol, y cáusticas por el método de área diferencial proyectadas
// sobre el fondo y las paredes. Las alturas siguen saliendo de NUESTRA simulación en la CPU (con
// su máscara): cada cuadro se suben a una textura junto con sus normales.
//
// El sombreado está portado (reescrito como GLSL en strings, sin plugins ni build) de
// threejs-water de Yong Su, a su vez basado en WebGL Water de Evan Wallace:
//   https://github.com/jeantimex/threejs-water   https://madebyevan.com/webgl-water/
//   MIT License — Original work Copyright (c) 2011 Evan Wallace,
//                 Modified work Copyright (c) 2026 Yong Su
// (ver LICENSE).
//
// El path tracer (three-gpu-pathtracer) no entiende ShaderMaterial: la malla realista va marcada
// `userData.noRender` y hay un "doble" físico (createWaterMesh, la misma simulación con
// MeshPhysicalMaterial) que se muestra solo para el render final con `forRender(true/false)`.
import { createWaterMesh } from './three.js';
import { packField, poolFrame, roundedRectPolygon, clampSun } from '../src/optics.js';
import { createPlanarReflection, REFLECTION_GLSL } from './reflection.js';

// ---------------------------------------------------------------------------------------------
// GLSL compartido. Todo en el espacio de la pileta: agua quieta en y = 0, lado más largo = 2
// (escala uniforme), así las constantes del original valen tal cual.
// ---------------------------------------------------------------------------------------------
const COMUN = /* glsl */ `
uniform vec3 uLight;        // hacia el sol (unitaria)
uniform vec3 uSunColor;
uniform vec3 uCenter;       // centro de la pileta en el mundo (y = nivel del agua)
uniform float uScale;       // unidades del mundo por unidad de la pileta
uniform vec2 uHalf;         // medio ancho y medio fondo (el mayor vale 1)
uniform float uDepth;       // profundidad
uniform float uRadius;      // radio de las esquinas
uniform float uRim;         // cuánto sube la pared sobre el agua
uniform sampler2D uField;   // (altura en unidades del mundo, máscara, normal.x, normal.z)
uniform vec4 uFieldMap;     // uv = xz · xy + zw
uniform sampler2D uCaustics;
uniform float uCausticFit;
uniform float uCausticIntensity;
const float ETA = 1.0 / 1.333;

vec4 waterField(vec2 xz) {
  vec4 f = texture2D(uField, xz * uFieldMap.xy + uFieldMap.zw);
  f.r /= uScale;
  return f;
}
vec3 fieldNormal(vec4 f, float gain) {
  vec2 s = clamp(f.ba * gain, vec2(-0.999), vec2(0.999));
  return normalize(vec3(s.x, sqrt(max(0.001, 1.0 - min(dot(s, s), 0.999))), s.y));
}
// Distancia hasta salir del rectángulo redondeado (desde adentro), en XZ.
float exitRect(vec2 o, vec2 r) {
  vec2 rr = vec2(abs(r.x) < 1e-7 ? 1e-7 : r.x, abs(r.y) < 1e-7 ? 1e-7 : r.y);
  vec2 t2 = (sign(rr) * uHalf - o) / rr;
  float t = min(t2.x, t2.y);
  if (uRadius > 0.0) {
    vec2 p = o + r * t;
    vec2 inner = uHalf - uRadius;
    if (abs(p.x) > inner.x && abs(p.y) > inner.y) {
      vec2 oc = o - sign(p) * inner;
      float a = dot(r, r), b = dot(oc, r), c = dot(oc, oc) - uRadius * uRadius;
      float disc = b * b - a * c;
      if (disc > 0.0 && a > 0.0) t = (-b + sqrt(disc)) / a;
    }
  }
  return t;
}
// Distancia hasta salir de la pileta (paredes o fondo; arriba está abierta).
float exitPool(vec3 o, vec3 r) {
  float t = exitRect(o.xz, r.xz);
  if (r.y < 0.0) t = min(t, (-uDepth - o.y) / r.y);
  return t;
}
vec3 sunInWater() { return refract(-uLight, vec3(0.0, 1.0, 0.0), ETA); }
// Dónde mirar la textura de cáusticas: el punto de la superficie desde el que la luz (con el agua
// plana) llega a p.
vec2 causticUV(vec3 p, vec3 rl) {
  vec2 q = p.xz - p.y * rl.xz / rl.y;
  return q / uHalf * (0.5 * uCausticFit) + 0.5;
}
`;

const PILETA = /* glsl */ `
uniform sampler2D uTiles;
uniform float uTileSize;    // unidades de la pileta por repetición de la textura
uniform float uAmbient;

void poolSurface(vec3 p, out vec3 n, out vec2 uv) {
  if (p.y < -uDepth + 1e-3) { n = vec3(0.0, 1.0, 0.0); uv = p.xz; return; }
  vec2 inner = uHalf - uRadius, q = abs(p.xz);
  if (uRadius > 0.0 && q.x > inner.x && q.y > inner.y) {
    vec2 d = normalize(p.xz - sign(p.xz) * inner);
    n = vec3(-d.x, 0.0, -d.y);
  } else if (q.x - uHalf.x > q.y - uHalf.y) n = vec3(-sign(p.x), 0.0, 0.0);
  else n = vec3(0.0, 0.0, -sign(p.z));
  uv = abs(n.x) > abs(n.z) ? vec2(p.z, p.y) : vec2(p.x, p.y);
}
vec3 wallColor(vec3 p) {
  vec3 n; vec2 uv;
  poolSurface(p, n, uv);
  vec3 col = texture2D(uTiles, uv / uTileSize).rgb;
  vec3 lp = p / vec3(uHalf.x, uDepth, uHalf.y);
  vec3 luz = vec3(uAmbient / max(length(lp), 1.0));
  if (p.y < waterField(p.xz).r) {
    vec3 rl = sunInWater();
    float diffuse = max(0.0, dot(-rl, n));
    luz += uSunColor * diffuse * texture2D(uCaustics, causticUV(p, rl)).r * uCausticIntensity;
  } else {
    // sobre el agua: sombra del borde de la pileta
    float diffuse = max(0.0, dot(uLight, n));
    float t = exitRect(p.xz, uLight.xz);
    float y = p.y + uLight.y * t;
    diffuse *= 1.0 / (1.0 + exp(-200.0 / (1.0 + 10.0 * t) * (y - uRim)));
    luz += uSunColor * diffuse * 0.5;
  }
  return col * luz;
}
`;

const SUPERFICIE_VERT = /* glsl */ `
uniform sampler2D uField;
uniform vec4 uFieldMap;
uniform vec3 uCenter;
uniform float uScale;
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vec2 xz = (w.xz - uCenter.xz) / uScale;
  w.y += texture2D(uField, xz * uFieldMap.xy + uFieldMap.zw).r;
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const SUPERFICIE_FRAG = /* glsl */ `
${COMUN}
${PILETA}
${REFLECTION_GLSL}
uniform vec3 uEye;          // la cámara, en el espacio de la pileta
uniform vec3 uSkyTop;
uniform vec3 uSkyBottom;
uniform vec3 uTint;
uniform float uClarity;     // unidades del mundo
uniform float uF0;
uniform float uFresnelPower;
#ifdef USE_SKY_CUBE
uniform samplerCube uSky;
uniform float uSkyFlip;
uniform float uSkyIntensity;
#endif
varying vec3 vWorld;

vec3 sunSpot(vec3 r) { return pow(max(0.0, dot(uLight, r)), 5000.0) * uSunColor * 10.0; }
vec3 skyColor(vec3 r) {
#ifdef USE_SKY_CUBE
  vec3 c = textureCube(uSky, vec3(uSkyFlip * r.x, r.yz)).rgb * uSkyIntensity;
#else
  vec3 c = mix(uSkyBottom, uSkyTop, sqrt(clamp(r.y, 0.0, 1.0)));
#endif
  return c + sunSpot(r);
}
vec3 surfaceRay(vec3 o, vec3 r) {
  float t = exitPool(o, r);
  vec3 hit = o + r * t;
  if (r.y < 0.0) return wallColor(hit) * pow(uTint, vec3(1.0 + t * uScale / uClarity));
  if (hit.y < uRim) return wallColor(hit);
  return skyColor(r);
}
void main() {
  vec3 p = (vWorld - uCenter) / uScale;
  vec2 inner = uHalf - uRadius, q = abs(p.xz);
  if (uRadius > 0.0 && q.x > inner.x && q.y > inner.y && length(q - inner) > uRadius) discard;
  vec4 f = waterField(p.xz);
  if (f.g < 0.5) discard;
  vec3 n = fieldNormal(f, 1.0);
  vec3 I = normalize(p - uEye);
  vec3 rr = reflect(I, n);
  vec3 reflejo = surfaceRay(p, rr);
  // el reflejo plano de la escena (la casa, los árboles, el cielo) reemplaza lo de arriba del agua
  if (rr.y > 0.0) {
    vec4 pr = planarReflection(vWorld, n);
    reflejo = mix(reflejo, pr.rgb + sunSpot(rr), pr.a);
  }
  vec3 refraccion = surfaceRay(p, refract(I, n, ETA));
  float fresnel = uF0 + (1.0 - uF0) * pow(1.0 - clamp(dot(n, -I), 0.0, 1.0), uFresnelPower);
  gl_FragColor = vec4(mix(refraccion, reflejo, fresnel), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const CAUSTICAS_VERT = /* glsl */ `
${COMUN}
uniform float uGain;
varying vec3 vOld;
varying vec3 vNew;
vec3 project(vec3 o, vec3 r, vec3 rl) {
  o += r * exitPool(o, r);
  return o + rl * ((-uDepth - o.y) / rl.y);
}
void main() {
  vec2 xz = position.xy * uHalf;
  vec4 f = waterField(xz);
  vec3 n = fieldNormal(f, uGain);
  vec3 rl = sunInWater();
  vec3 r = refract(-uLight, n, ETA);
  vOld = project(vec3(xz.x, 0.0, xz.y), rl, rl);
  vNew = project(vec3(xz.x, f.r, xz.y), r, rl);
  vec2 q = vNew.xz - vNew.y * rl.xz / rl.y;
  gl_Position = vec4(q / uHalf * uCausticFit, 0.0, 1.0);
}
`;

const CAUSTICAS_FRAG = /* glsl */ `
${COMUN}
varying vec3 vOld;
varying vec3 vNew;
void main() {
  // área diferencial: si las olas juntan los rayos, el área se achica y la luz se concentra
  float oldArea = length(dFdx(vOld)) * length(dFdy(vOld));
  float newArea = length(dFdx(vNew)) * length(dFdy(vNew));
  float c = min(oldArea / max(newArea, 1e-12), 20.0);
  // sombra de la pared del lado del sol
  vec3 rl = sunInWater();
  float t = exitRect(vNew.xz, -rl.xz);
  float y = vNew.y - rl.y * t;
  c *= 1.0 / (1.0 + exp(-200.0 / (1.0 + 10.0 * t) * (y - uRim)));
  gl_FragColor = vec4(c, 1.0, 0.0, 1.0);
}
`;

// el parche para materiales estándar (applyCaustics)
const PARCHE_FRAG = /* glsl */ `
${COMUN}
uniform float uPatchStrength;
varying vec3 vCauWorld;
vec3 causticLight(vec3 albedo) {
  vec3 p = (vCauWorld - uCenter) / uScale;
  if (abs(p.x) > uHalf.x || abs(p.z) > uHalf.y || p.y < -uDepth - 0.01) return vec3(0.0);
  if (p.y > waterField(p.xz).r) return vec3(0.0);
  vec3 n = normalize(cross(dFdx(vCauWorld), dFdy(vCauWorld)));
  if (dot(n, cameraPosition - vCauWorld) < 0.0) n = -n;
  vec3 rl = sunInWater();
  vec2 uv = causticUV(p, rl);
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec3(0.0);
  float d = max(0.0, dot(-rl, n));
  return albedo * uSunColor * d * texture2D(uCaustics, uv).r * uCausticIntensity * uPatchStrength;
}
`;

/** Textura de azulejos por defecto: un azulejo con su junta (se repite). */
function azulejoPorDefecto(THREE, color = '#dff1f5', junta = '#5f9fb0') {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  g.fillStyle = junta; g.fillRect(0, 0, 128, 128);
  g.fillStyle = color; g.fillRect(3, 3, 122, 122);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * La geometría de la pileta (paredes hacia adentro + fondo) para un contorno en XZ, con UV en
 * unidades de `tileSize` (cada pared usa el eje horizontal dominante, igual que el shader).
 * @param {typeof import('three')} THREE @param {import('../src/shape.js').Vec2[]} contorno
 * @param {{ bottom: number, top: number, center: [number, number], tileSize: number }} o
 */
export function createPoolGeometry(THREE, contorno, { bottom, top, center, tileSize }) {
  const n = contorno.length;
  const pos = [], nor = [], uv = [], idx = [];
  const [cx, cz] = center;
  // normal de cada lado, hacia adentro
  const nl = contorno.map((p, i) => {
    const q = contorno[(i + 1) % n];
    let x = -(q[1] - p[1]), z = q[0] - p[0];
    const l = Math.hypot(x, z) || 1; x /= l; z /= l;
    const mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2;
    if (x * (cx - mx) + z * (cz - mz) < 0) { x = -x; z = -z; }
    return [x, z];
  });
  const suave = Math.cos((35 * Math.PI) / 180);
  const normalEn = (i, lado) => { // normal del vértice i para el lado `lado` (suaviza curvas, no esquinas)
    const otro = lado === i ? (i + n - 1) % n : (i + 1) % n;
    const a = nl[lado], b = nl[otro];
    if (a[0] * b[0] + a[1] * b[1] < suave) return a;
    const x = a[0] + b[0], z = a[1] + b[1], l = Math.hypot(x, z);
    return [x / l, z / l];
  };
  const uvDe = (x, y, z, nn) => [(Math.abs(nn[0]) > Math.abs(nn[1]) ? z - cz : x - cx) / tileSize, (y - top) / tileSize];
  for (let i = 0; i < n; i++) {
    const p = contorno[i], q = contorno[(i + 1) % n];
    const np = normalEn(i, i), nq = normalEn((i + 1) % n, i);
    const base = pos.length / 3;
    for (const [pt, nn] of [[p, np], [q, nq]]) for (const y of [bottom, top]) {
      pos.push(pt[0], y, pt[1]); nor.push(nn[0], 0, nn[1]); uv.push(...uvDe(pt[0], y, pt[1], nl[i]));
    }
    // a=p abajo, b=p arriba, c=q abajo, d=q arriba; orientar para que la cara mire hacia adentro
    const ex = q[0] - p[0], ez = q[1] - p[1];
    // normal geométrica de (a, c, b) = (c − a) × (b − a) = (ex, 0, ez) × (0, h, 0) = (−ez·h, 0, ex·h)
    const haciaAdentro = -ez * nl[i][0] + ex * nl[i][1] > 0;
    if (haciaAdentro) idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    else idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  }
  // el fondo
  const forma = new THREE.Shape(contorno.map(([x, z]) => new THREE.Vector2(x, -z)));
  const fondo = new THREE.ShapeGeometry(forma).rotateX(-Math.PI / 2);
  const fp = fondo.attributes.position, base = pos.length / 3;
  for (let k = 0; k < fp.count; k++) {
    const x = fp.getX(k), z = fp.getZ(k);
    pos.push(x, bottom, z); nor.push(0, 1, 0); uv.push((x - cx) / tileSize, (z - cz) / tileSize);
  }
  const fi = /** @type {import('three').BufferAttribute} */ (fondo.index);
  for (let k = 0; k + 2 < fi.count; k += 3) {
    // que mire hacia arriba
    const a = fi.getX(k), b = fi.getX(k + 1), c = fi.getX(k + 2);
    const ax = fp.getX(a), az = fp.getZ(a), bx = fp.getX(b), bz = fp.getZ(b), cx2 = fp.getX(c), cz2 = fp.getZ(c);
    const ny = (cx2 - ax) * (bz - az) - (cz2 - az) * (bx - ax); // y de (b − a) × (c − a)
    if (ny > 0) idx.push(base + a, base + b, base + c); else idx.push(base + a, base + c, base + b);
  }
  fondo.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/**
 * @typedef {{
 *   THREE: typeof import('three'), renderer: import('three').WebGLRenderer,
 *   sim: ReturnType<typeof import('../src/sim.js').createWaterSim>,
 *   level?: number, depth?: number,
 *   pool?: { shape?: 'box' | 'rounded', radius?: number, bounds?: import('../src/shape.js').Bounds, rim?: number,
 *     tiles?: import('three').Texture | null, tileSize?: number, mesh?: boolean, material?: import('three').Material },
 *   sun?: { direction?: ArrayLike<number> | import('three').Vector3, color?: import('three').ColorRepresentation, intensity?: number },
 *   sky?: { top?: import('three').ColorRepresentation, bottom?: import('three').ColorRepresentation },
 *   envMap?: import('three').CubeTexture | null, envMapIntensity?: number,
 *   water?: { tint?: import('three').ColorRepresentation, clarity?: number, f0?: number, fresnelPower?: number },
 *   caustics?: { resolution?: number, grid?: number, intensity?: number, gain?: number },
 *   ambient?: number, standIn?: boolean,
 *   reflection?: boolean | { resolution?: number, every?: number, distortion?: number },
 * }} RealisticOptions
 *   renderer: hace falta para dibujar las cáusticas a una textura (se guarda y restaura su estado).
 *   level/depth: nivel del agua quieta y profundidad bajo ese nivel (unidades de la escena).
 *   pool.bounds: la caja XZ de la pileta (por defecto la de la simulación); pool.rim: cuánto sube la
 *   pared sobre el agua; pool.tiles: textura de azulejos (sin ella, una de un azulejo con junta);
 *   pool.tileSize: unidades por repetición de la textura; pool.mesh: false para no crear la pileta
 *   propia (si la escena ya tiene una: usá applyCaustics en su material).
 *   sun.direction: hacia el sol (se le pone un piso de 5° de elevación).
 *   water.tint: color del agua (se multiplica una vez y otra por cada `clarity` de camino);
 *   water.f0/fresnelPower: Schlick (el original: 0,25 y 3).
 *   caustics.gain: cuánto se exageran las pendientes para las cáusticas (las olas de la simulación
 *   en cm son suaves para una pileta de 1,5 m; 2 las hace visibles); caustics.intensity: cuánta luz
 *   suman; caustics.resolution: lado de la textura; caustics.grid: segmentos de la malla de rayos.
 *   ambient: luz pareja de la pileta vista a través del agua.
 *   reflection: reflejo plano de la escena (adapters/reflection.js; un render extra por cuadro):
 *   reemplaza al cielo analítico en lo que el agua refleja por encima de ella. Con reflejo, el
 *   Fresnel por defecto pasa a f0 0,02 y potencia 5 (físico).
 */

/**
 * Agua realista sobre una simulación del núcleo.
 * @param {RealisticOptions} o
 */
export function createRealisticWater(o) {
  const { THREE, renderer, sim, level = 0, depth = 150 } = o;
  if (!THREE || !renderer || !sim) throw new TypeError('createRealisticWater va con THREE, renderer y sim');
  const pool = o.pool ?? {};
  const sun = o.sun ?? {};
  const sky = o.sky ?? {};
  const agua = o.water ?? {};
  const cau = o.caustics ?? {};
  const { nx, nz, dx, dz } = sim;
  const sb = sim.bounds;
  const pb = pool.bounds ?? sb;
  const radio = pool.shape === 'rounded' ? (pool.radius ?? Math.min(pb.max[0] - pb.min[0], pb.max[1] - pb.min[1]) * 0.15) : 0;
  const rim = pool.rim ?? depth / 10;
  const marco = poolFrame({ bounds: pb, level, depth, radius: radio, rim });
  const S = marco.scale;
  const tileSize = pool.tileSize ?? (pool.tiles ? 100 : 20);

  // --- la textura de alturas + normales (HalfFloat: filtrable en cualquier WebGL2) ---
  const N = nx * nz;
  const empaque = new Float32Array(N * 4);
  const medio = new Uint16Array(N * 4);
  const campo = new THREE.DataTexture(medio, nx, nz, THREE.RGBAFormat, THREE.HalfFloatType);
  campo.minFilter = campo.magFilter = THREE.LinearFilter;
  campo.wrapS = campo.wrapT = THREE.ClampToEdgeWrapping;
  campo.generateMipmaps = false;
  const toHalf = THREE.DataUtils.toHalfFloat;
  function subirCampo() {
    packField(sim.heights, sim.mask, nx, nz, dx, dz, empaque);
    for (let k = 0; k < empaque.length; k++) medio[k] = toHalf(empaque[k]);
    campo.needsUpdate = true;
  }
  // uv del nodo i: (i + 0,5)/nx (centro del texel)
  const fieldMap = new THREE.Vector4(
    S / (dx * nx), S / (dz * nz),
    ((marco.center[0] - sb.min[0]) / dx + 0.5) / nx, ((marco.center[2] - sb.min[1]) / dz + 0.5) / nz,
  );

  // --- azulejos ---
  const azulejos = pool.tiles ?? azulejoPorDefecto(THREE);
  azulejos.wrapS = azulejos.wrapT = THREE.RepeatWrapping;
  azulejos.anisotropy = Math.max(azulejos.anisotropy, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
  azulejos.needsUpdate = true;

  // --- cáusticas ---
  const res = cau.resolution ?? 1024;
  const destino = new THREE.WebGLRenderTarget(res, res, {
    type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });
  destino.texture.generateMipmaps = false;

  const luz = new THREE.Vector3(...clampSun(sun.direction ? [sun.direction.x ?? sun.direction[0], sun.direction.y ?? sun.direction[1], sun.direction.z ?? sun.direction[2]] : [0.4, 0.8, 0.3]));
  let intensidadSol = sun.intensity ?? 1;
  const baseSol = new THREE.Color(sun.color ?? '#fff6e8');
  const colorSol = baseSol.clone().multiplyScalar(intensidadSol);

  /** Los uniforms (compartidos por la superficie, las cáusticas y los materiales parchados). */
  const U = {
    uLight: { value: luz },
    uSunColor: { value: colorSol },
    uCenter: { value: new THREE.Vector3(...marco.center) },
    uScale: { value: S },
    uHalf: { value: new THREE.Vector2(...marco.half) },
    uDepth: { value: marco.depth },
    uRadius: { value: marco.radius },
    uRim: { value: marco.rim },
    uField: { value: campo },
    uFieldMap: { value: fieldMap },
    uCaustics: { value: destino.texture },
    uCausticFit: { value: 0.9 },
    uCausticIntensity: { value: cau.intensity ?? 0.8 },
    uTiles: { value: azulejos },
    uTileSize: { value: tileSize / S },
    uAmbient: { value: o.ambient ?? 0.3 },
    uEye: { value: new THREE.Vector3() },
    uSkyTop: { value: new THREE.Color(sky.top ?? '#3b78c9') },
    uSkyBottom: { value: new THREE.Color(sky.bottom ?? '#dbe9f7') },
    uSky: { value: o.envMap ?? null },
    uSkyFlip: { value: o.envMap && !o.envMap.isRenderTargetTexture ? -1 : 1 },
    uSkyIntensity: { value: o.envMapIntensity ?? 1 },
    uTint: { value: new THREE.Color(agua.tint ?? new THREE.Color(0.5, 0.85, 0.94)) },
    uClarity: { value: agua.clarity ?? 400 },
    uF0: { value: agua.f0 ?? (o.reflection ? 0.02 : 0.25) },
    uFresnelPower: { value: agua.fresnelPower ?? (o.reflection ? 5 : 3) },
    uGain: { value: cau.gain ?? 2 },
    uPatchStrength: { value: 1 },
  };

  const matCausticas = new THREE.ShaderMaterial({
    vertexShader: CAUSTICAS_VERT, fragmentShader: CAUSTICAS_FRAG, uniforms: U,
    blending: THREE.NoBlending, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
  });
  const grilla = cau.grid ?? 256;
  const mallaCausticas = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, grilla, grilla), matCausticas);
  mallaCausticas.frustumCulled = false;
  const escenaCausticas = new THREE.Scene();
  escenaCausticas.add(mallaCausticas);
  const camCausticas = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const colorPrevio = new THREE.Color();
  function dibujarCausticas() {
    const previo = renderer.getRenderTarget(), alfa = renderer.getClearAlpha();
    renderer.getClearColor(colorPrevio);
    const xr = renderer.xr.enabled; renderer.xr.enabled = false;
    renderer.setRenderTarget(destino);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, false, false);
    renderer.render(escenaCausticas, camCausticas);
    renderer.setRenderTarget(previo);
    renderer.setClearColor(colorPrevio, alfa);
    renderer.xr.enabled = xr;
  }

  // --- la superficie: una grilla nx × nz (todos los cuadros; la máscara descarta en el shader) ---
  const g = new THREE.BufferGeometry();
  {
    const pos = new Float32Array(N * 3), idx = [];
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) pos.set([sb.min[0] + i * dx, 0, sb.min[1] + j * dz], (j * nx + i) * 3);
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const c = j * nx + i; idx.push(c, c + nx, c + 1, c + 1, c + nx, c + nx + 1); }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(idx);
    // la caja incluye las olas (para que no la recorte el frustum)
    g.boundingBox = new THREE.Box3(new THREE.Vector3(sb.min[0], -depth, sb.min[1]), new THREE.Vector3(sb.max[0], depth, sb.max[1]));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
  }
  // reflejo plano (opcional): sus uniforms van con los demás; sin reflejo, apagado
  const reflOpc = o.reflection === true ? {} : o.reflection || null;
  const reflejo = reflOpc ? createPlanarReflection({ THREE, level, resolution: reflOpc.resolution, every: reflOpc.every, distortion: reflOpc.distortion }) : null;
  Object.assign(U, reflejo ? reflejo.uniforms : { tReflection: { value: null }, uReflMatrix: { value: new THREE.Matrix4() }, uReflEnabled: { value: 0 }, uReflDistortion: { value: 0 } });
  const matSuperficie = new THREE.ShaderMaterial({
    vertexShader: SUPERFICIE_VERT, fragmentShader: SUPERFICIE_FRAG, uniforms: U,
    defines: o.envMap ? { USE_SKY_CUBE: '' } : {},
  });
  const mesh = new THREE.Mesh(g, matSuperficie);
  mesh.name = 'agua-realista';
  mesh.position.y = level;
  Object.assign(mesh.userData, { noRender: true, noEdge: true, noAO: true });
  const ojo = new THREE.Vector3();
  mesh.onBeforeRender = (_r, _s, cam) => {
    ojo.setFromMatrixPosition(cam.matrixWorld);
    U.uEye.value.copy(ojo).sub(U.uCenter.value).divideScalar(S);
  };
  reflejo?.attach(mesh);

  // --- la pileta propia (material estándar con las cáusticas parchadas: la ve el path tracer) ---
  /** @type {import('three').Mesh | null} */ let poolMesh = null;
  if (pool.mesh !== false) {
    const contorno = roundedRectPolygon(pb, radio, 12);
    const geo = createPoolGeometry(THREE, contorno, { bottom: level - depth, top: level + rim, center: [marco.center[0], marco.center[2]], tileSize });
    const mat = pool.material ?? new THREE.MeshStandardMaterial({ map: azulejos, roughness: 0.35, metalness: 0 });
    applyCaustics(mat, { uniforms: U });
    poolMesh = new THREE.Mesh(geo, mat);
    poolMesh.name = 'pileta';
    poolMesh.receiveShadow = true;
  }

  // --- el doble físico para el path tracer ---
  /** @type {ReturnType<typeof createWaterMesh> | null} */
  const doble = o.standIn === false ? null : createWaterMesh({ THREE, sim, level, depth, reflection: reflOpc ?? false });
  if (doble) {
    doble.mesh.name = 'agua-render';
    doble.mesh.visible = false;
    doble.mesh.userData.renderOnly = true;
    reflejo?.hide(doble.mesh);
    doble.reflection?.hide(mesh);
  }

  let sucio = true;
  subirCampo();
  dibujarCausticas();

  const api = {
    mesh, sim,
    /** La pileta propia (null con pool.mesh: false). */
    pool: poolMesh,
    /** La malla física (MeshPhysicalMaterial) para el path tracer; invisible salvo en forRender(true). */
    standIn: doble ? doble.mesh : null,
    /** El reflejo plano (null sin `reflection`): { enabled, resolution, every, distortion, hide(...) }. */
    reflection: reflejo,
    /** El reflejo del doble físico (se dibuja solo cuando el doble está visible). */
    standInReflection: doble?.reflection ?? null,
    /** Los uniforms compartidos (para ajustar en vivo: uCausticIntensity, uTint, uF0, …). */
    uniforms: U,
    /** La textura de cáusticas (por si se quiere usar en otro material). */
    causticsTexture: destino.texture,
    /** El render target de las cáusticas (HalfFloat, R = cuánta luz concentra cada punto; 1 = agua plana). */
    causticsTarget: destino,
    get level() { return level; },
    /**
     * Avanza la simulación dt segundos, sube las alturas y redibuja las cáusticas. Llamarlo en
     * cada cuadro (antes de renderer.render).
     * @param {number} dt
     */
    update(dt) {
      if (sim.step(dt) > 0) { subirCampo(); sucio = true; }
      if (sucio) { dibujarCausticas(); sucio = false; }
    },
    /** Después de tocar la simulación por fuera (drop sin step, reset, setShape). */
    refresh() { subirCampo(); sucio = true; },
    /**
     * El sol: dirección hacia el sol y color (con intensidad opcional).
     * @param {ArrayLike<number> | import('three').Vector3} [dir] @param {import('three').ColorRepresentation} [color] @param {number} [intensity]
     */
    setSun(dir, color, intensity) {
      if (dir) {
        const d = /** @type {any} */ (dir);
        U.uLight.value.set(...clampSun([d.x ?? d[0], d.y ?? d[1], d.z ?? d[2]]));
      }
      if (color !== undefined) baseSol.set(color);
      if (intensity !== undefined) intensidadSol = intensity;
      U.uSunColor.value.copy(baseSol).multiplyScalar(intensidadSol);
      sucio = true;
      return api;
    },
    /** El cielo en degradé (sin envMap): arriba y en el horizonte. */
    setSky(top, bottom) {
      if (top !== undefined) U.uSkyTop.value.set(top);
      if (bottom !== undefined) U.uSkyBottom.value.set(bottom);
      return api;
    },
    /**
     * Intercambia la malla realista por la física para el path tracer: llamar forRender(true)
     * antes de `motor.render()` y forRender(false) después.
     * @param {boolean} on
     */
    forRender(on) {
      if (!doble) return api;
      if (on) doble.sync();
      mesh.visible = !on;
      doble.mesh.visible = !!on;
      return api;
    },
    dispose() {
      g.dispose(); matSuperficie.dispose(); matCausticas.dispose(); mallaCausticas.geometry.dispose();
      destino.dispose(); campo.dispose();
      if (!pool.tiles) azulejos.dispose();
      if (poolMesh) { poolMesh.geometry.dispose(); if (!pool.material) /** @type {any} */ (poolMesh.material).dispose(); }
      doble?.dispose(); reflejo?.dispose();
    },
  };
  return api;
}

/**
 * Parcha un material estándar de three (MeshStandardMaterial, MeshPhysicalMaterial, Lambert,
 * Phong…) para que reciba las cáusticas del agua en lo que quede bajo la superficie: sirve para la
 * pileta de un modelo importado. Se suma a la luz que el material ya calcula (no reemplaza la luz
 * directa del sol). Encadena un onBeforeCompile previo.
 * @param {import('three').Material} material
 * @param {{ uniforms: Record<string, { value: any }> }} water lo que devuelve createRealisticWater
 * @param {{ strength?: number }} [o]
 */
export function applyCaustics(material, water, { strength } = {}) {
  const U = water.uniforms;
  if (strength !== undefined) U.uPatchStrength.value = strength;
  const previo = material.onBeforeCompile;
  material.onBeforeCompile = (shader, r) => {
    previo?.call(material, shader, r);
    for (const k of ['uLight', 'uSunColor', 'uCenter', 'uScale', 'uHalf', 'uDepth', 'uRadius', 'uRim', 'uField', 'uFieldMap', 'uCaustics', 'uCausticFit', 'uCausticIntensity', 'uPatchStrength']) shader.uniforms[k] = U[k];
    shader.vertexShader = 'varying vec3 vCauWorld;\n' + shader.vertexShader.replace(
      '#include <worldpos_vertex>', '#include <worldpos_vertex>\n  vCauWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${PARCHE_FRAG}\nvoid main() {`)
      .replace('#include <opaque_fragment>', 'outgoingLight += causticLight(diffuseColor.rgb);\n  #include <opaque_fragment>');
  };
  const clave = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () => (clave ? clave() : '') + '|caustics';
  material.needsUpdate = true;
  return material;
}
