# Cambios

## 0.2.1 — 2026-12-11

- Compatible con three 0.187: los ejemplos pasan a three 0.187.0. El agua simple, la realista, el
  reflejo plano y las cáusticas andan igual (probados con 0.187); el código no cambia.

## 0.2.0 — 2026-12-10

- Modo realista (`threejs-water-engine/realistic`): `createRealisticWater` dibuja la superficie
  con reflejo y refracción trazados contra la pileta (caja o caja redondeada), Fresnel (Schlick),
  color del agua según el camino, cielo en degradé o cubemap con el sol, y cáusticas por área
  diferencial sobre el fondo y las paredes. Las alturas siguen saliendo de la simulación en la
  CPU (textura HalfFloat con altura, máscara y normal). Sombreado portado de threejs-water
  (Yong Su) / WebGL Water (Evan Wallace), MIT.
- Pileta propia (`createPoolGeometry`, material estándar) y `applyCaustics(material, agua)` para
  sumarle las cáusticas a cualquier material estándar (la pileta de un modelo importado).
- Doble físico para el path tracer: `standIn` + `forRender(on)`; la malla realista va con
  `userData.noRender`.
- Núcleo: `src/optics.js` (puro): `packField`, `poolFrame`, `roundedRectPolygon`, `schlick`,
  `sunDirection`, `clampSun`, `refractedSun`, con pruebas.
- Reflejo plano de la escena (`adapters/reflection.js`, export `./reflection`): cámara espejada
  sobre el plano del agua, recorte oblicuo (perspectiva) o `clippingPlanes` (ortográfica), a
  `resolution` del visor cada `every` cuadros, muestreado corrido por la normal de las ondas y
  mezclado por Fresnel (Schlick, F0 0,02). Se dibuja desde el onBeforeRender del agua (toma la
  cámara en uso). `reflection: true | {…}` en `createWaterMesh`, `waterFromMesh` (parche
  onBeforeCompile del MeshPhysicalMaterial) y `createRealisticWater`; `water.reflection` =
  `{ enabled, resolution, every, distortion, hide() }`.
- `createWaterMesh(...).sync()`: copia la simulación a la malla sin avanzarla.
- Ejemplo `examples/realista.html` (pileta 850 × 740 × 150 cm, caja/redondeada, sol móvil, modo
  simple para comparar, columnas y un árbol en el borde para ver el reflejo).

## 0.1.1 — 2026-12-11

- `attachPointer(...).set({ strength, radius, hover })` y `.settings`: el toque se ajusta en vivo.
- Valores por defecto más calmos: speed 0,6, damping 0,01, toque a 0,8 celdas de altura.

## 0.1.0 — 2026-12-11

- Primera versión: simulación de alturas con ecuación de onda en cualquier forma (polígono o
  huella de malla), gotas, viento, altura/normal; adaptador three con MeshPhysicalMaterial
  estándar (entra al path tracer), forma desde una malla, tocar con el puntero; ejemplo.
