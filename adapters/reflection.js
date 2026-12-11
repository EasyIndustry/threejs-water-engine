// Reflejo plano del agua: la escena vista desde una cámara espejada respecto del plano del agua
// (y = level), dibujada a una textura. El agua la muestrea con la posición del mundo proyectada por
// la cámara espejada, corrida por la normal de las ondas (así el reflejo ondula), y la mezcla con
// la refracción por Fresnel.
//
// Se dibuja desde `onBeforeRender` de la malla del agua (como el Reflector de three): toma el
// renderer, la escena y la cámara del render en curso, así que sirve igual con cámara perspectiva
// u ortográfica aunque la app las cambie, y no hace falta pasarle nada. Durante ese render las
// mallas de agua se esconden (no se reflejan a sí mismas) y una bandera global evita la recursión
// con otras superficies que usen este mismo reflejo. Para no reflejar lo que está bajo el agua: en
// perspectiva, plano de recorte oblicuo en la proyección; en ortográfica, renderer.clippingPlanes.
//
// Costo: un render extra de la escena por cuadro (a `resolution` del visor, cada `every` cuadros).

let reflejando = false;

/**
 * @param {{ THREE: typeof import('three'), level?: number, resolution?: number, every?: number,
 *   distortion?: number, clipBias?: number, hide?: import('three').Object3D[] }} o
 *   resolution: fracción del tamaño del visor (0,5 = la mitad); every: cada cuántos cuadros se
 *   redibuja; distortion: cuánto corre la normal de las ondas el muestreo (en uv de la textura);
 *   hide: mallas que no deben aparecer en el reflejo (el agua misma; se suman con hide()).
 */
export function createPlanarReflection({ THREE, level = 0, resolution = 0.5, every = 1, distortion = 0.3, clipBias = 0.003, hide = [] }) {
  const destino = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 0 });
  destino.texture.generateMipmaps = false;
  const camPersp = new THREE.PerspectiveCamera();
  const camOrto = new THREE.OrthographicCamera();
  const matriz = new THREE.Matrix4();
  const normal = new THREE.Vector3(0, 1, 0);
  const plano = new THREE.Plane();
  const clip = new THREE.Vector4(), q = new THREE.Vector4();
  const posCam = new THREE.Vector3(), punto = new THREE.Vector3(), vista = new THREE.Vector3(), mira = new THREE.Vector3(), objetivo = new THREE.Vector3();
  const rot = new THREE.Matrix4(), tam = new THREE.Vector2(), colorPrevio = new THREE.Color();
  const ocultas = new Set(hide);
  let nivel = level, cuadro = 0;

  /** Los uniforms que muestrean el reflejo (compartirlos con el material del agua). */
  const uniforms = {
    tReflection: { value: destino.texture },
    uReflMatrix: { value: matriz },
    uReflEnabled: { value: 1 },
    uReflDistortion: { value: distortion },
  };

  const refl = {
    uniforms,
    texture: destino.texture,
    /** Mapea el mundo a la textura del reflejo (sesgo · proyección · vista de la cámara espejada). */
    matrix: matriz,
    enabled: true,
    resolution,
    every,
    get level() { return nivel; },
    set level(y) { nivel = y; },
    get distortion() { return uniforms.uReflDistortion.value; },
    set distortion(v) { uniforms.uReflDistortion.value = v; },
    /** Suma mallas que no deben aparecer en el reflejo. @param {...import('three').Object3D} objs */
    hide(...objs) { for (const o of objs) if (o) ocultas.add(o); return refl; },
    /**
     * Dibuja el reflejo para esta cámara. Se llama solo desde onBeforeRender (ver attach), pero se
     * puede llamar a mano fuera de un render.
     * @param {import('three').WebGLRenderer} renderer @param {import('three').Object3D} scene @param {import('three').Camera} camera
     */
    render(renderer, scene, camera) {
      uniforms.uReflEnabled.value = refl.enabled ? 1 : 0;
      if (!refl.enabled || reflejando) return;
      if (cuadro++ % Math.max(1, Math.round(refl.every)) !== 0) return;
      const cam = /** @type {any} */ (camera);
      if (!cam.isPerspectiveCamera && !cam.isOrthographicCamera) return;
      posCam.setFromMatrixPosition(cam.matrixWorld);
      punto.set(posCam.x, nivel, posCam.z);
      vista.subVectors(punto, posCam);
      if (vista.dot(normal) > 0) return; // la cámara está bajo el agua

      // la cámara espejada
      const virt = cam.isOrthographicCamera ? camOrto : camPersp;
      rot.extractRotation(cam.matrixWorld);
      vista.reflect(normal).negate().add(punto);
      mira.set(0, 0, -1).applyMatrix4(rot).add(posCam);
      objetivo.subVectors(punto, mira).reflect(normal).negate().add(punto);
      virt.position.copy(vista);
      virt.up.set(0, 1, 0).applyMatrix4(rot).reflect(normal);
      virt.lookAt(objetivo);
      virt.far = cam.far; virt.near = cam.near;
      virt.layers.mask = cam.layers.mask;
      virt.updateMatrixWorld();
      virt.projectionMatrix.copy(cam.projectionMatrix);
      virt.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
      matriz.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(virt.projectionMatrix).multiply(virt.matrixWorldInverse);

      if (virt.isPerspectiveCamera) {
        // plano de recorte oblicuo (Lengyel): lo de abajo del agua no entra
        plano.setFromNormalAndCoplanarPoint(normal, punto).applyMatrix4(virt.matrixWorldInverse);
        clip.set(plano.normal.x, plano.normal.y, plano.normal.z, plano.constant);
        const e = virt.projectionMatrix.elements;
        q.set((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
        clip.multiplyScalar(2 / clip.dot(q));
        e[2] = clip.x; e[6] = clip.y; e[10] = clip.z + 1 - clipBias; e[14] = clip.w;
        virt.projectionMatrixInverse.copy(virt.projectionMatrix).invert();
      }

      // tamaño
      renderer.getDrawingBufferSize(tam);
      const w = Math.max(1, Math.round(tam.x * refl.resolution)), h = Math.max(1, Math.round(tam.y * refl.resolution));
      if (destino.width !== w || destino.height !== h) destino.setSize(w, h);

      // render
      const previas = [];
      for (const o of ocultas) { previas.push(o.visible); o.visible = false; }
      const target = renderer.getRenderTarget(), xr = renderer.xr.enabled, sombras = renderer.shadowMap.autoUpdate;
      const planos = renderer.clippingPlanes, alfa = renderer.getClearAlpha();
      renderer.getClearColor(colorPrevio);
      reflejando = true;
      try {
        renderer.xr.enabled = false;
        renderer.shadowMap.autoUpdate = false;
        if (virt.isOrthographicCamera) renderer.clippingPlanes = [new THREE.Plane(normal, -nivel + clipBias)];
        renderer.setRenderTarget(destino);
        renderer.setClearColor(0x000000, 0); // alfa 0 donde no hay nada: el agua usa su cielo
        renderer.state.buffers.depth.setMask(true);
        if (renderer.autoClear === false) renderer.clear();
        renderer.render(/** @type {any} */ (scene), virt);
      } finally {
        reflejando = false;
        renderer.setRenderTarget(target);
        renderer.setClearColor(colorPrevio, alfa);
        renderer.clippingPlanes = planos;
        renderer.xr.enabled = xr;
        renderer.shadowMap.autoUpdate = sombras;
        let k = 0; for (const o of ocultas) o.visible = previas[k++];
      }
    },
    /**
     * Engancha el reflejo al onBeforeRender de una malla (la del agua), encadenando el que tuviera,
     * y la suma a las ocultas.
     * @param {import('three').Mesh} mesh
     */
    attach(mesh) {
      ocultas.add(mesh);
      const previo = mesh.onBeforeRender;
      mesh.onBeforeRender = function (renderer, scene, camera, ...rest) {
        previo.call(this, renderer, scene, camera, ...rest);
        refl.render(renderer, scene, camera);
      };
      return refl;
    },
    dispose() { destino.dispose(); },
  };
  return refl;
}

/** GLSL para muestrear el reflejo (va con los uniforms de createPlanarReflection). */
export const REFLECTION_GLSL = /* glsl */ `
uniform sampler2D tReflection;
uniform mat4 uReflMatrix;
uniform float uReflEnabled;
uniform float uReflDistortion;
// worldPos: el punto de la superficie; n: su normal en el mundo (Y arriba)
vec4 planarReflection(vec3 worldPos, vec3 n) {
  if (uReflEnabled < 0.5) return vec4(0.0);
  vec4 c = uReflMatrix * vec4(worldPos, 1.0);
  if (c.w <= 0.0) return vec4(0.0);
  vec2 uv = c.xy / c.w + n.xz * uReflDistortion;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture2D(tReflection, uv);
}
`;

/**
 * Parcha un material estándar (el MeshPhysicalMaterial del modo simple) para que mezcle el reflejo
 * plano por Fresnel (Schlick). El path tracer ignora el parche (y refleja por su cuenta).
 * @param {import('three').Material} material @param {ReturnType<typeof createPlanarReflection>} refl
 * @param {{ f0?: number, strength?: number }} [o]
 */
export function applyPlanarReflection(material, refl, { f0 = 0.02, strength = 1 } = {}) {
  const previo = material.onBeforeCompile;
  const extra = { uReflF0: { value: f0 }, uReflStrength: { value: strength } };
  material.onBeforeCompile = (shader, r) => {
    previo?.call(material, shader, r);
    Object.assign(shader.uniforms, refl.uniforms, extra);
    shader.vertexShader = 'varying vec3 vReflWorld;\n' + shader.vertexShader.replace(
      '#include <worldpos_vertex>', '#include <worldpos_vertex>\n  vReflWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `${REFLECTION_GLSL}\nuniform float uReflF0;\nuniform float uReflStrength;\nvarying vec3 vReflWorld;\nvoid main() {`)
      .replace('#include <opaque_fragment>', `{
    vec3 nW = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
    vec3 vV = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
    float fr = uReflF0 + (1.0 - uReflF0) * pow(1.0 - clamp(dot(normal, vV), 0.0, 1.0), 5.0);
    vec4 rf = planarReflection(vReflWorld, nW);
    outgoingLight = mix(outgoingLight, rf.rgb, clamp(fr * rf.a * uReflStrength, 0.0, 1.0));
  }
  #include <opaque_fragment>`);
  };
  const clave = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () => (clave ? clave() : '') + '|planar-reflection';
  material.needsUpdate = true;
  return extra;
}
