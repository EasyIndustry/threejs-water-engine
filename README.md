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
| `adapters/three.js` | `createWaterMesh`, `footprint` (huella de una malla), `waterFromMesh`, `attachPointer` |

**Costo.** 128 × 128 en la CPU sobra para una pileta; la transmisión de three cuesta un render
extra de la escena por cuadro.

## Pruebas

```
node --test
```

A ojo: `examples/index.html` (servido por HTTP desde la raíz: `python3 -m http.server`).

## Próximo

Cáusticas proyectadas sobre el fondo y las paredes, salpicaduras (threejs-particle-engine), cosas
que caen y hacen ondas, simulación en GPU para superficies grandes, sol del clima en los brillos.

## Licencia

MIT
