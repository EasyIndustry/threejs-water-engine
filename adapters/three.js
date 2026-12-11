// El agua en three: una malla que sigue a la simulación (vértices y normales en la CPU, cada
// cuadro) con un MeshPhysicalMaterial estándar (transmisión, ior 1,33, atenuación celeste). Sin
// shader propio: se ve con las luces, sombras y entorno de three, y entra igual al path tracer
// (three-gpu-pathtracer entiende transmission/ior). La transmisión cuesta un render extra de la
// escena por cuadro.
//
// También: la forma desde una malla (la pileta de un modelo importado) y tocar el agua con el
// puntero. No depende de ningún motor: el rayo y el reclamo del gesto se inyectan.
import { createWaterSim } from '../src/sim.js';
import { createPlanarReflection, applyPlanarReflection } from './reflection.js';

/**
 * La huella de una malla vista desde arriba: los triángulos que miran hacia arriba, en XZ del
 * mundo, y la altura más alta de esos triángulos (el nivel del agua).
 * @param {typeof import('three')} THREE @param {import('three').Object3D} objeto @param {{ up?: number }} [o]
 */
export function footprint(THREE, objeto, { up = 0.7 } = {}) {
  /** @type {number[]} */ const tris = [];
  let nivel = -Infinity;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  objeto.updateWorldMatrix(true, true);
  objeto.traverse((m) => {
    if (!/** @type {any} */ (m).isMesh) return;
    const g = /** @type {import('three').Mesh} */ (m).geometry, pos = g.attributes.position, idx = g.index;
    const cuantos = idx ? idx.count : pos.count;
    for (let k = 0; k + 2 < cuantos; k += 3) {
      const [i0, i1, i2] = idx ? [idx.getX(k), idx.getX(k + 1), idx.getX(k + 2)] : [k, k + 1, k + 2];
      a.fromBufferAttribute(pos, i0).applyMatrix4(m.matrixWorld);
      b.fromBufferAttribute(pos, i1).applyMatrix4(m.matrixWorld);
      c.fromBufferAttribute(pos, i2).applyMatrix4(m.matrixWorld);
      n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).normalize();
      if (Math.abs(n.y) < up) continue; // paredes y bordes verticales no son agua
      tris.push(a.x, a.z, b.x, b.z, c.x, c.z);
      nivel = Math.max(nivel, a.y, b.y, c.y);
    }
  });
  if (!tris.length) throw new Error('la malla no tiene caras horizontales para hacer agua');
  return { triangles: tris, level: nivel };
}

/**
 * La malla del agua para una simulación.
 * @param {{ THREE: typeof import('three'), sim: ReturnType<typeof createWaterSim>, level?: number, depth?: number, material?: import('three').Material,
 *   reflection?: boolean | { resolution?: number, every?: number, distortion?: number, f0?: number, strength?: number } }} o
 *   level: altura de la superficie quieta; depth: profundidad (para el espesor de la transmisión).
 *   reflection: reflejo plano de la escena (ver adapters/reflection.js): parchea el material por
 *   onBeforeCompile y se dibuja solo en el onBeforeRender de la malla (un render extra). El path
 *   tracer ignora el parche y refleja por su cuenta.
 */
export function createWaterMesh({ THREE, sim, level = 0, depth = 150, material, reflection = false }) {
  const { nx, nz, dx, dz } = sim;
  const b = sim.bounds;
  const pos = new Float32Array(nx * nz * 3), nor = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    pos.set([b.min[0] + i * dx, level, b.min[1] + j * dz], c * 3);
    nor.set([0, 1, 0], c * 3);
    uv.set([i / (nx - 1), j / (nz - 1)], c * 2);
  }
  const g = new THREE.BufferGeometry();
  const aPos = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
  const aNor = new THREE.BufferAttribute(nor, 3).setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('position', aPos); g.setAttribute('normal', aNor); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const indices = () => {
    const m = sim.mask, out = [];
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const c = j * nx + i;
      const q = [c, c + 1, c + nx, c + nx + 1];
      const adentro = q.filter((x) => m[x]).length;
      if (adentro === 4) out.push(c, c + nx, c + 1, c + 1, c + nx, c + nx + 1);
      else if (adentro === 3) { // la esquina del borde: el triángulo que queda adentro
        if (!m[c]) out.push(c + 1, c + nx, c + nx + 1);
        else if (!m[c + 1]) out.push(c, c + nx, c + nx + 1);
        else if (!m[c + nx]) out.push(c, c + nx + 1, c + 1);
        else out.push(c, c + nx, c + 1);
      }
    }
    return out;
  };
  g.setIndex(indices());
  g.computeBoundingSphere();
  const mat = material ?? new THREE.MeshPhysicalMaterial({
    color: '#ffffff', metalness: 0, roughness: 0.03, transmission: 1, ior: 1.33, thickness: depth,
    attenuationColor: '#3fa7c4', attenuationDistance: depth * 1.6, envMapIntensity: 1.2, specularIntensity: 1,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'agua';
  mesh.receiveShadow = true;
  mesh.userData.noEdge = true; // el contorno fino dibujaría cada onda
  mesh.userData.noAO = true;

  /** @type {ReturnType<typeof createPlanarReflection> | null} */
  let reflejo = null;
  if (reflection) {
    const r = reflection === true ? {} : reflection;
    reflejo = createPlanarReflection({ THREE, level, resolution: r.resolution, every: r.every, distortion: r.distortion });
    applyPlanarReflection(mat, reflejo, { f0: r.f0, strength: r.strength });
    reflejo.attach(mesh);
  }

  let nivel = level;
  /** Copia las alturas a los vértices y recalcula normales por diferencias centrales. */
  function sincronizar() {
    const h = sim.heights, m = sim.mask;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i, hc = h[c];
      pos[c * 3 + 1] = nivel + hc;
      const l = i > 0 && m[c - 1] ? h[c - 1] : hc, r = i < nx - 1 && m[c + 1] ? h[c + 1] : hc;
      const u = j > 0 && m[c - nx] ? h[c - nx] : hc, d = j < nz - 1 && m[c + nx] ? h[c + nx] : hc;
      const gx = (r - l) / (2 * dx), gz = (d - u) / (2 * dz), len = Math.hypot(gx, 1, gz);
      nor[c * 3] = -gx / len; nor[c * 3 + 1] = 1 / len; nor[c * 3 + 2] = -gz / len;
    }
    aPos.needsUpdate = true; aNor.needsUpdate = true;
  }

  return {
    mesh, sim,
    get level() { return nivel; },
    set level(y) { nivel = y; if (reflejo) reflejo.level = y; sincronizar(); },
    /** El reflejo plano (null sin `reflection`): { enabled, resolution, every, distortion, hide(...) }. */
    reflection: reflejo,
    /** Avanza la simulación dt segundos y actualiza la malla. Llamarlo en cada cuadro. */
    update(/** @type {number} */ dt) { if (sim.step(dt) > 0) sincronizar(); },
    /** Copia el estado actual de la simulación a la malla sin avanzarla (si otro la avanza). */
    sync: sincronizar,
    /** Rehace los triángulos (después de sim.setShape). */
    rebuild() { g.setIndex(indices()); sincronizar(); },
    dispose() { g.dispose(); if (!material) mat.dispose(); reflejo?.dispose(); },
  };
}

/**
 * Agua desde una malla (la pileta de un modelo): forma = su huella desde arriba, nivel = su cara
 * más alta (menos `below`). Esconde la malla original si `hide`.
 * @param {typeof import('three')} THREE @param {import('three').Object3D} objeto
 * @param {{ resolution?: number, below?: number, depth?: number, hide?: boolean, speed?: number, damping?: number, ambient?: number,
 *   reflection?: boolean | { resolution?: number, every?: number, distortion?: number, f0?: number, strength?: number } }} [o]
 *   reflection: como en createWaterMesh (ojo: `resolution` de afuera es la de la simulación).
 */
export function waterFromMesh(THREE, objeto, { resolution = 128, below = 0, depth = 150, hide = true, reflection = false, ...sim } = {}) {
  const { triangles, level } = footprint(THREE, objeto);
  const s = createWaterSim({ triangles, resolution, ...sim });
  const w = createWaterMesh({ THREE, sim: s, level: level - below, depth, reflection });
  if (hide) objeto.visible = false;
  return w;
}

/**
 * Tocar el agua con el puntero: arrastrar sobre el agua hace ondas (y el gesto no mueve la
 * cámara); afuera del agua el gesto sigue siendo de la cámara. Con hover, pasar por encima
 * también deja una estela suave.
 * @param {{ THREE: typeof import('three'), water: ReturnType<typeof createWaterMesh>, dom: HTMLElement,
 *   ray: (x: number, y: number) => { origin: number[], dir: number[] },
 *   claim?: (fn: (e: PointerEvent) => 'app' | 'camera' | undefined) => () => void,
 *   strength?: number, radius?: number, hover?: boolean }} o
 */
export function attachPointer({ THREE, water, dom, ray, claim, strength, radius, hover = false }) {
  const s = water.sim;
  const celda = Math.max(s.dx, s.dz);
  const fuerza = () => strength ?? celda * 0.8;
  const radio = () => radius ?? celda * 4;
  const plano = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const r = new THREE.Ray();
  let activo = true, tocando = false;
  /** @type {[number, number] | null} */ let ultimo = null;

  function donde(/** @type {PointerEvent} */ e) {
    const rect = dom.getBoundingClientRect();
    const q = ray(e.clientX - rect.left, e.clientY - rect.top);
    r.origin.set(q.origin[0], q.origin[1], q.origin[2]); r.direction.set(q.dir[0], q.dir[1], q.dir[2]).normalize();
    plano.constant = -water.level;
    const p = r.intersectPlane(plano, new THREE.Vector3());
    return p && s.inside(p.x, p.z) ? /** @type {[number, number]} */ ([p.x, p.z]) : null;
  }
  function estela(/** @type {[number, number]} */ p, /** @type {number} */ f) {
    if (!ultimo) { s.drop(p, f, radio()); ultimo = p; return; }
    const d = Math.hypot(p[0] - ultimo[0], p[1] - ultimo[1]), paso = radio() * 0.5;
    const n = Math.floor(d / paso);
    for (let k = 1; k <= n; k++) s.drop([ultimo[0] + ((p[0] - ultimo[0]) * k * paso) / d, ultimo[1] + ((p[1] - ultimo[1]) * k * paso) / d], f * 0.6, radio());
    if (n) ultimo = p;
  }
  const alBajar = (/** @type {PointerEvent} */ e) => { if (!activo || e.button !== 0) return; const p = donde(e); if (!p) return; tocando = true; ultimo = null; dom.setPointerCapture?.(e.pointerId); estela(p, fuerza()); };
  const alMover = (/** @type {PointerEvent} */ e) => {
    if (!activo) return;
    if (!tocando && !hover) return;
    const p = donde(e);
    if (!p) { ultimo = null; return; }
    estela(p, tocando ? fuerza() : fuerza() * 0.25);
  };
  const alSubir = () => { tocando = false; ultimo = null; };
  dom.addEventListener('pointerdown', alBajar); dom.addEventListener('pointermove', alMover);
  dom.addEventListener('pointerup', alSubir); dom.addEventListener('pointercancel', alSubir);
  const soltar = claim ? claim((e) => (activo && e.button === 0 && donde(e) ? 'app' : 'camera')) : null;
  return {
    get enabled() { return activo; },
    set enabled(v) { activo = !!v; tocando = false; },
    set hover(v) { hover = !!v; },
    /**
     * Cambia cómo se toca: strength (altura de la gota, en unidades de la escena), radius (tamaño
     * de la gota), hover (dejar estela al pasar por encima). null vuelve al valor por defecto.
     * @param {{ strength?: number | null, radius?: number | null, hover?: boolean }} o
     */
    set(o) {
      if ('strength' in o) { if (o.strength !== null && !(o.strength >= 0)) throw new RangeError('strength va >= 0'); strength = o.strength ?? undefined; }
      if ('radius' in o) { if (o.radius !== null && !(o.radius > 0)) throw new RangeError('radius va > 0'); radius = o.radius ?? undefined; }
      if ('hover' in o) hover = !!o.hover;
      return this;
    },
    /** Cómo se toca ahora: { strength, radius, hover }. */
    get settings() { return { strength: fuerza(), radius: radio(), hover }; },
    dispose() { dom.removeEventListener('pointerdown', alBajar); dom.removeEventListener('pointermove', alMover); dom.removeEventListener('pointerup', alSubir); dom.removeEventListener('pointercancel', alSubir); soltar?.(); },
  };
}
