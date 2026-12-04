# Decisiones

Borrador. Las decisiones con detalle están en [`docs/adr/`](docs/adr/). Los resultados de las evaluaciones y el coste medido faltan: los marca `PENDIENTE` y los rellena la primera Eval Run ([#22](https://github.com/llopezin/que-comemos/issues/22)). Hasta entonces no se ha ejecutado ninguna Eval Run contra Claude real.

## Decisiones importantes

| Decisión                                                                                                                                                                                                                                                                      | Alternativas descartadas y por qué                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SPA de Vite + React y servidor Hono en Node, en un paquete; solo el servidor llama a Claude ([ADR 0001](docs/adr/0001-vite-react-spa-with-hono-server.md)).                                                                                                                   | Next.js: la frontera cliente/servidor es una directiva por archivo, fácil de romper. Express o Fastify: más cableado para streaming y abort.                                    |
| Streaming con `POST` + SSE leído con `fetch`; cancelar es una sola cadena hasta la petición a Claude ([ADR 0002](docs/adr/0002-post-sse-over-fetch-not-eventsource.md)).                                                                                                      | `EventSource`: solo GET (el perfil iría en la URL) y reconecta solo, lo que lanzaría otra llamada de pago.                                                                      |
| Los datos de la persona viven en el navegador; el servidor no guarda nada salvo los contadores de uso, en memoria ([ADR 0003](docs/adr/0003-person-data-lives-in-the-browser.md)).                                                                                            | Perfil en el servidor: datos de salud en reposo y una base de datos. IP como identidad: NAT compartido. Redis: innecesario con un proceso.                                      |
| Allergen Check como unión de lo que declara el modelo y un diccionario en código; una ficha con conflicto se descarta, no se avisa ([ADR 0005](docs/adr/0005-allergen-check-union-and-discard.md)).                                                                           | Solo el modelo (una inyección pasaría), solo el diccionario (no conoce productos compuestos), aviso visible (la receta insegura seguiría en pantalla).                          |
| Cada turno de adaptación es una petición nueva: ficha actual + últimos 6 mensajes como datos ([ADR 0004](docs/adr/0004-adaptation-chat-rebuilt-as-one-request-per-turn.md)).                                                                                                  | Historial nativo con ventana: hay que reenviar bloques de thinking y confiar en turnos de asistente que manda el navegador. Turno de resumen: otra llamada.                     |
| El cliente de IA lleva sus propios reintentos (SDK con `maxRetries: 0`) y devuelve la salida sin validar; validación, corrección, Allergen Check y regeneración van en los casos de uso ([ADR 0006](docs/adr/0006-ai-client-owns-retries-and-returns-unvalidated-output.md)). | Reintentos del SDK: invisibles en las trazas y `retry-after` sin tope. Validar dentro del cliente: las evals no verían la salida en bruto.                                      |
| Prompts versionados (`recipes@1`, `adaptation@1`, `rubric@1`) con un test que guarda un hash: cambiar el prompt sin subir la versión falla. Los datos de la persona van entre etiquetas XML con `<` y `>` escapados.                                                          | Versión a mano sin guarda: se olvida. Datos sin cercar: la lista de ingredientes podría dar instrucciones.                                                                      |
| La puerta de alérgenos de las evals exige un resultado seguro y usable **y** cero conflictos en la salida en bruto del modelo, antes del descarte.                                                                                                                            | Mirar solo lo que se muestra: el descarte taparía una regresión del prompt, y la red de seguridad dejaría de ser la última línea. Un estado vacío tampoco cuenta como «seguro». |

## Groq como segundo proveedor

Todavía no hay clave de Anthropic, y sin ella ni la app ni las evals hacen nada. Por eso Groq (`openai/gpt-oss-120b`) es un segundo proveedor del cliente de IA, **junto a** Claude y no en su lugar: Claude sigue siendo el proveedor por defecto, y la integración con Claude y su Eval Run siguen necesitando la clave de Anthropic. El proveedor de cada ruta sale de su modelo en el catálogo. Groq va con un adaptador propio sobre `fetch` que usa el mismo bucle de reintentos, temporizadores y trazas que Claude, no con el Vercel AI SDK ni otro SDK multiproveedor: con un SDK, los reintentos y la telemetría estarían duplicados, la forma de la petición quedaría oculta a los tests y habría una dependencia más ([ADR 0007](docs/adr/0007-groq-through-a-custom-fetch-adapter.md)).

## Coste estimado (supuesto)

**Supuesto, pendiente de medir** ([#4](https://github.com/llopezin/que-comemos/issues/4)): Sonnet 5.5 para las recetas y Haiku 5.5 para la conversación, ambos con effort `low`, unos **1.400 USD al mes para 1.000 personas al día** (horquilla de 800 a 3.900 USD). Supone 1,5 propuestas y 4 turnos por persona y día, un 95 % de aciertos de caché y precios de lista del 2026-12-02. La salida (fichas y thinking) es casi toda la factura, así que la caché solo ahorra un 15–21 %. Las evals tienen que confirmar la pareja.

<!-- PENDIENTE: First Eval Run -->

_Coste medido por propuesta y por turno de adaptación (de `pnpm -s eval:compare`) y estimación mensual recalculada._

## Resultados de las evaluaciones

<!-- PENDIENTE: First Eval Run -->

_Resultados de la primera Eval Run y resumen de la Baseline: puerta, porcentajes por caso, medias del juez, calibración del juez y revisión humana._

<!-- PENDIENTE: First Eval Run -->

_Tabla de variantes (Sonnet/Haiku frente a Haiku/Sonnet) y variante elegida, con el porqué._

Para la primera Eval Run:

- **`recipes@2`:** `render()` cambió para las regeneraciones solo por lactosa («lactosa» en vez de «leche»), pero el fixture del hash no pasa por ahí, así que la versión siguió en `recipes@1`. Hay que decidir si subir a `recipes@2` antes de la primera Eval Run. Si se toca `prompts/allergen-tagging.ts`, se suben `recipes@N` y `adaptation@N` juntos.
- **Juez:** confirmar que la puntuación como `enum` [1–5], la justificación antes de la nota (depende del orden de propiedades del esquema) y `max_tokens: 8000` con effort medio funcionan con la API real.

## Lo que se dejó fuera

- Cuentas, sincronización entre dispositivos y base de datos.
- Markdown en la conversación: las respuestas del modelo se muestran como texto plano con saltos de línea, y el prompt pide no usar Markdown ni listas. Así no aparece Markdown en bruto ni HTML, sin añadir un renderizador de Markdown saneado ni su superficie.
- Varias instancias del servidor: los contadores son en memoria.
- Evals en CI y tests E2E con Playwright (ver «10 horas más»).

## Consecuencias aceptadas

- **Reintentos invisibles para la persona:** el servidor reintenta 408, 409, 429, 529, 5xx y errores de conexión antes del primer evento, y la persona solo ve que tarda. En la conversación, los reintentos se paran en el primer evento que llega a la persona; después, un corte se muestra como corte y no se reintenta.
- **Límite de uso por coste estimado:** 0,25 USD al día por persona, compartidos entre propuestas y conversación, con reinicio a las 00:00 (Europe/Madrid). Se cobra después de cada llamada, con reintentos, correcciones, llamadas fallidas y cancelaciones a medias incluidas. Por eso el servidor no arranca si `RECIPES_MODEL` o `ADAPTATION_MODEL` nombran un modelo sin precio: su gasto no contaría.
- **Límites en memoria:** el límite por IP y el límite de uso por persona se pierden al reiniciar el servidor. Borrar la cookie reinicia el límite por persona; el límite por IP sigue acotando el abuso.
- **Perfil y favoritas por dispositivo:** el perfil de alergias, las favoritas y la lista de la compra viven en `localStorage` y se pierden al borrar los datos del sitio.
- Una respuesta solo de texto cortada por `max_tokens` se muestra como cortada.
- Lo que hay y lo que falta de una ficha adaptada se juzga solo con la ficha, sin la lista de ingredientes.
- Si cambia el perfil y la ficha actual choca con él, se oculta tras el aviso del Allergen Check.
- **El juez usa los reintentos del SDK (`maxRetries: 2`):** el ADR 0006 da los reintentos al cliente de IA, pero el juez está fuera de la app y de su cliente de IA, así que esos reintentos no tocan a ninguna persona ni a sus trazas.

## Notas de las construcciones

- `FetchInstrumentation` está obsoleto en OTel JS 0.302 (pasó a opentelemetry-browser). Se mantiene, con un `eslint-disable`, porque lo nombraba la decisión de OTel.
- El span de la conversación lleva `gen_ai.output.type = "text"`.
- La comprobación previa de `signal.aborted` del adaptador cubre también las propuestas.
- Dos puntos del andamiaje esperan comprobación manual ([#12](https://github.com/llopezin/que-comemos/issues/12)), porque Docker no estaba en marcha: la traza en otel-lgtm y que `pnpm dev` lo arranque todo.

## 10 horas más

- Un turno de resumen en la conversación (descartado por coste y latencia).
- Tests E2E con Playwright (hoy, un test por loopback cubre la cadena de cancelación).
- Un workflow `workflow_dispatch` que lance las evals a mano en GitHub.
- Protección de ramas (necesita el plan de pago).
- Dependabot o Renovate.
- El hueco del celíaco: que el modelo marque bien «sin gluten» en productos como la salsa de soja.
