# threejs-water-engine

Agua interactiva como datos. Una grilla de alturas con la ecuación de onda dentro de **cualquier
forma** (un polígono en XZ o la huella de una malla vista desde arriba): ondas al tocar, viento,
paredes que reflejan, y la altura y la normal en cualquier punto (para que floten cosas).

El núcleo es puro (sin three ni DOM, JS + JSDoc, sin build ni dependencias). El adaptador three
dibuja la superficie con un **`MeshPhysicalMaterial` estándar** (transmisión, ior 1,33,
atenuación celeste) cuyos vértices y normales se actualizan en la CPU cada cuadro: sin shader
propio, así recibe luces, sombras y entorno de three y **entra igual al path tracer**
(three-gpu-pathtracer entiende transmission/ior).

```js
import { createWaterSim } from 'threejs-water-engine';
import { createWaterMesh, waterFromMesh, attachPointer } from 'threejs-water-engine/three';

const sim = createWaterSim({ polygon: [[0, 0], [600, 0], [600, 220], [260, 220], [260, 500], [0, 500]], resolution: 128 });
const agua = createWaterMesh({ THREE, sim, level: -15, depth: 135 });
scene.add(agua.mesh);
// o desde la pileta de un modelo importado: forma = su huella, nivel = su cara más alta
const agua2 = waterFromMesh(THREE, mallaDeLaPileta, { resolution: 128 });

attachPointer({ THREE, water: agua, dom: renderer.domElement, ray, claim });   // arrastrar hace ondas
// en cada cuadro:
agua.update(dt);
sim.height(x, z);   // para flotar
sim.drop([x, z], fuerza, radio);
```

## Modo realista

`threejs-water-engine/realistic` dibuja la misma simulación con un shader propio: reflejo y
refracción trazando rayos contra la pileta (caja o caja redondeada), mezcla Fresnel (Schlick),
color del agua según el camino recorrido, cielo (degradé con colores o un `CubeTexture`) con el
sol, y **cáusticas** (método de área diferencial) sobre el fondo y las paredes. Las alturas siguen
saliendo de la simulación en la CPU: cada cuadro se suben a una textura HalfFloat (altura,
máscara, normal). Todo se parametriza con el tamaño real (cm).

```js
import { createWaterSim, roundedRectPolygon, sunDirection } from 'threejs-water-engine';
import { attachPointer } from 'threejs-water-engine/three';
import { createRealisticWater, applyCaustics } from 'threejs-water-engine/realistic';

const bounds = { min: [-425, -370], max: [425, 370] };
const sim = createWaterSim({ polygon: roundedRectPolygon(bounds, 120), bounds, resolution: 160 });
const agua = createRealisticWater({
  THREE, renderer, sim, level: -15, depth: 135,
  pool: { shape: 'rounded', radius: 120, rim: 15, tiles: texturaAzulejos, tileSize: 100 },
  sun: { direction: sunDirection(55, 35), color: '#fff3e0', intensity: 1 },
  sky: { top: '#3b78c9', bottom: '#dbe9f7' },          // o envMap: cubeTexture
  reflection: { resolution: 0.5, every: 1 },            // reflejo plano de la escena (opcional)
});
scene.add(...[agua.mesh, agua.pool, agua.standIn].filter(Boolean)); // pool/standIn son null con mesh/standIn: false
// en cada cuadro, antes de renderer.render:
agua.update(dt);
// del motor de clima:
agua.setSun(dir, color, intensidad); agua.setSky(sky.top, sky.bottom);
```

Devuelve `{ mesh, pool, standIn, reflection, standInReflection, uniforms, causticsTexture, update(dt), refresh(), setSun(dir,
color, intensity), setSky(top, bottom), forRender(on), dispose() }`. `attachPointer` funciona igual
(`water: agua`). Ajustes en vivo por `agua.uniforms` (`uCausticIntensity`, `uGain`, `uTint`,
`uClarity`, `uF0`, `uFresnelPower`, `uAmbient`).

## Reflejo plano

El agua refleja la escena real (la casa, los árboles, el cielo de fondo), no solo el envMap:
`adapters/reflection.js` dibuja la escena desde una cámara espejada respecto del plano del agua a
una textura (HalfFloat, a `resolution` del tamaño del visor, cada `every` cuadros), sin lo que está
bajo el agua (plano de recorte oblicuo en perspectiva; `renderer.clippingPlanes` en ortográfica).
El agua la muestrea con la posición del mundo proyectada, **corrida por la normal de las ondas**
(el reflejo ondula al tocar), y la mezcla con la refracción por **Fresnel (Schlick, F0 ≈ 0,02)**.

```js
// modo simple (MeshPhysicalMaterial parchado por onBeforeCompile; el path tracer ignora el
// parche y refleja por su cuenta)
const agua = createWaterMesh({ THREE, sim, level: -15, depth: 135, reflection: { resolution: 0.5, every: 1 } });
// modo realista: reemplaza al cielo analítico en lo que el agua refleja por encima de ella
const agua = createRealisticWater({ ..., reflection: true });
// en vivo
agua.reflection.enabled = false; agua.reflection.resolution = 0.35; agua.reflection.every = 2;
agua.reflection.hide(otraMalla);   // que no aparezca en el reflejo
```

No necesita `renderer`, `scene` ni `camera`: se dibuja en el `onBeforeRender` de la malla del
agua (como el Reflector de three) con el render en curso, así que sigue a la cámara aunque la app
cambie entre perspectiva y ortográfica. La malla del agua (y su doble) se esconden durante ese
render, y una bandera global evita la recursión entre aguas con reflejo (otras superficies
reflejantes propias deberían ocultarse con `hide()`). Donde el reflejo no dibujó nada (sin
`scene.background`) queda alfa 0 y se usa el cielo/envMap. **Costo: un render extra de la escena
por cuadro** (a la resolución elegida; `every: 2` lo divide por dos). Sombras: no se recalculan en
ese render.

**Path tracer.** three-gpu-pathtracer no ve ShaderMaterial. `agua.mesh` va con
`userData.noRender = true` (y `noEdge`, `noAO`); `agua.standIn` es la malla física de siempre
(`createWaterMesh`, misma simulación) con `userData.renderOnly = true` e invisible. Para el
render final:

```js
agua.forRender(true);    // sincroniza el doble, esconde el realista y muestra el físico
await motor.render();
agua.forRender(false);
```

La pileta propia (`agua.pool`) es un `MeshStandardMaterial` con las cáusticas parchadas: la ve el
path tracer sin doble. Para la pileta de un modelo importado: `pool: { mesh: false, bounds, tiles }`
(con `pool: { mesh: false }` → `agua.pool` es null) y `applyCaustics(material, agua)` en sus materiales (onBeforeCompile; se ven a través del agua en
el modo simple/físico, porque la superficie realista es opaca).

**Límites.** La refracción y el reflejo trazan contra una pileta **analítica** (caja o caja
redondeada alineada a los ejes, con los azulejos que se le pasen): una pileta importada no se ve a
través del agua realista (se ve la analítica; conviene pasarle la misma textura), y las formas que
no son caja (la L) se trazan contra su caja. Sin `reflection`, los objetos (la pelota) no se reflejan; nunca se
refractan, y lo que está bajo el agua queda tapado. Sin vista desde abajo del agua. Costo GPU: un pase de
cáusticas por cuadro (malla de 256² a una textura de 1024² HalfFloat) y unos pocos rayos analíticos
por píxel del agua; en la CPU, empaquetar y convertir a half la grilla (~22 k nodos).

## Convenciones

- Escena con **Y arriba**; la forma y la caja van en **XZ**, en la unidad de la escena.
- `speed` (0-1) es qué tan rápido viajan las ondas: `k = speed · 0,5` (por encima de 0,5 el
  esquema explota, por eso el tope). `damping` es cuánto se apagan por paso. Paso fijo de 1/120 s
  con tope de subpasos por cuadro.
- Las paredes reflejan (un vecino fuera de la forma cuenta como la altura del propio nodo).
- `attachPointer` recibe `ray(x, y) → { origin, dir }` y opcionalmente `claim(fn)` (como
  `motor.view.ray` / `motor.view.claim` de threejs-render-engine): sobre el agua el gesto es de la
  app; afuera, de la cámara.

## Qué hay

| | |
|---|---|
| `src/shape.js` | punto en polígono, máscara desde polígono o desde triángulos XZ, grilla para una caja |
| `src/sim.js` | `createWaterSim()`: ecuación de onda, `drop`, `step`, `height`, `normal`, `inside`, viento, `setShape` |
| `src/optics.js` | puro: `packField` (alturas + normales para la GPU), `poolFrame`, `roundedRectPolygon`, `schlick`, `sunDirection`, `clampSun`, `refractedSun` |
| `adapters/three.js` | `createWaterMesh`, `footprint` (huella de una malla), `waterFromMesh`, `attachPointer` |
| `adapters/realistic.js` | `createRealisticWater`, `applyCaustics`, `createPoolGeometry` |
| `adapters/reflection.js` | `createPlanarReflection`, `applyPlanarReflection`, `REFLECTION_GLSL` |

**Costo.** 128 × 128 en la CPU sobra para una pileta; la transmisión de three cuesta un render
extra de la escena por cuadro.

## Pruebas

```
node --test
```

A ojo: `examples/index.html` y `examples/realista.html` (servidos por HTTP desde la raíz:
`python3 -m http.server`).

## Próximo

Salpicaduras (threejs-particle-engine), cosas
que caen y hacen ondas, simulación en GPU para superficies grandes, sol del clima en los brillos.

## Licencia

MIT. El sombreado del modo realista está portado de
[threejs-water](https://github.com/jeantimex/threejs-water) (MIT, Original work Copyright (c) 2011
Evan Wallace, Modified work Copyright (c) 2026 Yong Su), basado en
[WebGL Water](https://madebyevan.com/webgl-water/) de Evan Wallace. Ver la nota en `LICENSE`.
