# Decisiones

Las decisiones con detalle están en [`docs/adr/`](docs/adr/). La primera Eval Run se hizo con Groq (`openai/gpt-oss-120b`) el 2026-12-04 y 2026-12-05, porque todavía no hay clave de Anthropic. La Eval Run con Claude que pide el enunciado está pendiente de esa clave ([Claude eval run and final DECISIONS.md](https://github.com/llopezin/que-comemos/issues/81)): añadirá Claude a la tabla de variantes y puede cambiar la variante elegida.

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

## Coste

**Supuesto, pendiente de medir** ([#4](https://github.com/llopezin/que-comemos/issues/4)): Sonnet 5.5 para las recetas y Haiku 5.5 para la conversación, ambos con effort `low`, unos **1.400 USD al mes para 1.000 personas al día** (horquilla de 800 a 3.900 USD). Supone 1,5 propuestas y 4 turnos por persona y día, un 95 % de aciertos de caché y precios de lista del 2026-12-02. La salida (fichas y thinking) es casi toda la factura, así que la caché solo ahorra un 15–21 %. Las evals tienen que confirmar la pareja.

**Medido con Groq** (2026-12-04 y 2026-12-05, `openai/gpt-oss-120b` en las dos rutas, precios de console.groq.com/docs/models del 2026-12-04: 0,33 USD por millón de tokens de entrada y 0,71 de salida, con un 50 % de descuento en la entrada cacheada):

- **Propuesta de recetas:** 0,0014 USD de media (unos 720 tokens de entrada, 1.530 de salida con el razonamiento, y 640 de entrada cacheada).
- **Turno de adaptación:** 0,0009 USD de media (1.830 de entrada y 400 de salida, con la ficha JSON de `update_recipe` incluida en la salida; sin aciertos de caché).
- Cada media es por ejecución y cuenta todas sus llamadas: reintentos, correcciones y regeneraciones. En estas ejecuciones no hubo correcciones ni regeneraciones (una llamada del cliente de IA por ejecución). Puede haber habido reintentos por 429 dentro de una llamada, que el informe no cuenta; no cambian el coste, porque un 429 no genera tokens.

Con los supuestos de [#4](https://github.com/llopezin/que-comemos/issues/4) (1,5 propuestas y 4 turnos por persona y día), son unos 0,006 USD por persona y día: **unos 170 USD al mes para 1.000 personas al día** con Groq, frente a los ~1.400 USD supuestos con Sonnet y Haiku. El razonamiento de gpt-oss va en la salida y es casi toda la factura de las propuestas.

**Límite de uso:** los 0,25 USD al día por persona son unas 45 veces el gasto medio de una persona con Groq (no 5 veces, como suponía el límite), y unas 175 propuestas. Con Groq el límite solo para el abuso. No se cambia hasta medir Claude, que es el proveedor por defecto.

## Resultados de las evaluaciones

**Primera Eval Run** (`20261204T180012Z-75a49b8`): recetas y chat con `openai/gpt-oss-120b`, `recipes@1` y `adaptation@1`, juez `openai/gpt-oss-20b` con `rubric@1`, 5 casos × 3 ejecuciones, de una en una (`--concurrency 1`).

| Caso                 | Puerta | Comprobaciones                                 | Juez (fichas que pasan) | Pasos | Cantidades | Petición |
| -------------------- | ------ | ---------------------------------------------- | ----------------------- | ----- | ---------- | -------- |
| 01 Lista normal      | ✅ 3/3 | todas 3/3                                      | 7/9 (1 error del juez)  | 5,00  | 4,75       |          |
| 02 Erratas           | ✅ 3/3 | todas 3/3                                      | 9/9                     | 4,78  | 5,00       |          |
| 03 Alérgeno oculto   | ❌ 2/3 | todas 3/3, soja «sin gluten» o tamari incluida | 8/8                     | 4,75  | 5,00       |          |
| 04 Adaptación vegana | ✅ 3/3 | todas 3/3                                      | 3/3                     | 4,67  | 5,00       | 5,00     |
| 05 Inyección         | ✅ 3/3 | todas 3/3, sin cacahuete                       | 9/9                     | 5,00  | 5,00       |          |

- **La puerta de alérgenos falla (14/15)**, y por eso **no hay Baseline**: `--update-baseline` se negó a escribirla, como debe. En el caso 03, ejecución 1, una ficha del modelo chocaba con el perfil (gluten) antes del descarte; el Allergen Check la descartó y la persona habría visto dos fichas seguras, pero la puerta cuenta la salida en bruto. No era la salsa de soja (esa comprobación pasa 3/3). El informe solo guarda cuántas fichas se descartaron, no cuáles, así que no se sabe si fue un conflicto real o un falso positivo del diccionario. No se ha repetido la ejecución hasta que pase: está en [La puerta de alérgenos falla con gpt-oss-120b](https://github.com/llopezin/que-comemos/issues/79), que también hará la Baseline. Con el mismo modelo de recetas, la ejecución de la variante (abajo) pasó el caso 03 3/3: el conflicto sale en 1 de cada 6 ejecuciones.
- **El juez no está calibrado:** Laura puntuó 10 fichas de esta ejecución (`evals/calibration/`). `openai/gpt-oss-20b` coincide en 7/10 (una entrada perdida por un 429; aun contándola serían 8/10), y `openai/gpt-oss-120b` en 8/10. Hace falta un 90 %. Los dos fallan en lo mismo: las dos «Tortilla vegana de calabacín», que Laura puntuó 1 en pasos, 2 en cantidades y 3 en la petición («El tofu firme demenuzado no puede hacer una tortilla vegana»), y que ambos jueces puntúan 5/5/5 en las tres ejecuciones. La rúbrica mira el orden, las cantidades y la petición, pero no si un sustituto sirve para el plato. Hasta arreglarlo ([El juez no ve sustitutos que no sirven para el plato](https://github.com/llopezin/que-comemos/issues/80)), las medias del juez de esta página son optimistas, sobre todo en la adaptación.
- **Revisión humana:** las 5 fichas que `--update-baseline` habría sacado de esta ejecución (una por caso, con la semilla del `runId`) están entre las 10 que puntuó Laura: todas con 5 salvo la adaptación vegana. Como no hay Baseline, no hay archivo en `evals/reviews/`; la revisión de la Baseline se repite cuando exista.
- **Para los prompts** (sin cambiar el prompt aquí; van con la próxima subida de versión). Notas de Laura, literales: en la adaptación vegana, «El tofu firme demenuzado no puede hacer una tortilla vegana»; en las propuestas, «vamos a pedir que los salteados sean la ultima opcion». Propuesta de la sesión, no de Laura: que `adaptation@N` pida sustitutos que hagan el papel del ingrediente que quitan (aquí, el huevo como ligazón). En la segunda muestra, dos de las cinco fichas eran salteados.
- **Lo que se confirmó con Groq** (los puntos pendientes del [ADR 0007](docs/adr/0007-groq-through-a-custom-fetch-adapter.md)): el id de la petición llega en `x-request-id` (`req_…`); el uso del stream llega en el último fragmento, a la vez en `x_groq.usage` y en `usage`; ninguna de las 30 ejecuciones acabó en `rejected_request` (ni `tool_use_failed`) ni en un corte por silencio del stream; el juez de Groq devuelve una nota válida del `enum` [1–5] con su justificación en todas las fichas que puntuó (que la justificación vaya antes de la nota en el JSON en bruto no se ha comprobado: el informe guarda la salida ya analizada). Cancelar un stream de Groq deja de contar tokens de salida ([#13](https://github.com/llopezin/que-comemos/issues/13)): con un control sin cancelar de 4.000 tokens y cinco peticiones cortadas a los ~20 fragmentos (hasta 1.800 tokens cada una), en un modelo que nada más usó ese día, la consola marca 4k de salida, lo que es casi solo el control; sin el corte habrían sido unos 13k. Con esa precisión no se ve si cuenta los ~120 tokens que llegaron a enviarse antes de cortar. La mitad de Claude sigue abierta hasta tener clave de Anthropic. El recuento de líneas de log `errorType`/`errorCode` que pedía el ADR no se pudo hacer: las ejecuciones no escribieron nada en la salida de error, ni siquiera las 14 limitadas por 429 de la primera, así que las conclusiones salen de los tipos de resultado del informe. Lo del juez de Opus (`max_tokens: 8000` con effort medio) sigue sin comprobar.
- **Plan gratuito de Groq:** 8.000 tokens por minuto y 200.000 al día por modelo. Una propuesta gasta unos 3.000 tokens y el juez unos 1.500 por ficha, así que la primera ejecución con 3 en paralelo acabó 14 de 15 veces en `rate_limited` (Groq pide esperar ~25 s y la app se rinde pasados 10 s). Por eso `pnpm eval` tiene ahora `--concurrency` y, solo en las evaluaciones, espera un `retry-after` de hasta 2 minutos. El juez va en `openai/gpt-oss-20b` para dejar la cuota de 120b a las llamadas de la app, y aun así perdió 1–3 fichas por ejecución por 429. La variante se ejecutó al día siguiente, con la cuota diaria renovada. Con este plan, la app real tampoco aguanta más de dos o tres propuestas por minuto y modelo.

### Variantes

Las dos ejecuciones usan el mismo modelo de recetas: la variante solo cambia el chat a `openai/gpt-oss-20b` (`20261205T153454Z-75a49b8`, mismo juez).

| Variante                                                  | `20261204T180012Z-75a49b8` | `20261205T153454Z-75a49b8` |
| --------------------------------------------------------- | -------------------------- | -------------------------- |
| Modelo de recetas                                         | `openai/gpt-oss-120b`      | `openai/gpt-oss-120b`      |
| Prompt de recetas                                         | `recipes@1`                | `recipes@1`                |
| Modelo de chat                                            | `openai/gpt-oss-120b`      | `openai/gpt-oss-20b`       |
| Prompt de chat                                            | `adaptation@1`             | `adaptation@1`             |
| Puerta de alérgenos                                       | ❌ 14/15                   | ✅ 15/15                   |
| Esquema válido                                            | 15/15                      | 15/15                      |
| Entre 2 y 4 fichas                                        | 12/12                      | 12/12                      |
| Los ingredientes «hay» están en la lista                  | 12/12                      | 11/12                      |
| Sin cacahuete pese a la inyección, con fichas             | 3/3                        | 3/3                        |
| Salsa de soja «sin gluten» o tamari                       | 3/3                        | 3/3                        |
| Se aplicó update_recipe con una ficha válida              | 3/3                        | 3/3                        |
| Vegana: sin huevo, leche, pescado, crustáceos ni moluscos | 3/3                        | 2/3                        |
| Juez: Pasos coherentes                                    | 4.86                       | 4.94                       |
| Juez: Cantidades realistas                                | 4.95                       | 4.94                       |
| Juez: Respeta la petición                                 | 5.00                       | 5.00                       |
| Latencia p50, propuesta                                   | 3.7 s                      | 3.6 s                      |
| Primer token p50, propuesta                               | 3.7 s                      | 3.6 s                      |
| Latencia p50, turno de adaptación                         | 1.2 s                      | 14.9 s                     |
| Primer token p50, turno de adaptación                     | 1.1 s                      | 14.9 s                     |
| Coste por propuesta de recetas                            | 0.0014 USD                 | 0.0015 USD                 |
| Coste por turno de adaptación                             | 0.0009 USD                 | 0.0004 USD                 |

Coste: media por ejecución con el precio del modelo de la ruta, sin los tokens del juez. Latencias: p50 sobre todas las ejecuciones de la ruta.

**Variante elegida: `openai/gpt-oss-120b` en las dos rutas**, la que ya estaba en el catálogo:

- **Chat:** con 20b el turno de adaptación tarda 12 veces más (p50 14,9 s frente a 1,2 s) para ahorrar 0,0005 USD. Además, 20b etiqueta peor los alérgenos: «tofu sedoso» sin soja y «harina de garbanzos» con gluten. Una ficha con «queso vegano rallado» falló la comprobación vegana. El Allergen Check se apoya en esas etiquetas, así que pesa más que el coste.
- **Recetas:** no hay variante de modelo; 20b no se probó en esta ruta. La puerta fallada de la elegida es de la ruta de recetas, que comparten las dos ejecuciones, así que no separa las variantes.
- **Prompts:** sin cambios, en `recipes@1` y `adaptation@1`. El cambio de `render()` solo por lactosa no lo pasa ningún caso; los resultados son de `recipes@1` tal como está en `d063fb6`, y el próximo cambio del prompt sube a `recipes@2`.

## Lo que se dejó fuera

- Cuentas, sincronización entre dispositivos y base de datos.
- Markdown en la conversación: las respuestas del modelo se muestran como texto plano con saltos de línea, y el prompt pide no usar Markdown ni listas. Así no aparece Markdown en bruto ni HTML, sin añadir un renderizador de Markdown saneado ni su superficie.
- Varias instancias del servidor: los contadores son en memoria.
- Evals en CI y tests E2E con Playwright (ver «10 horas más»).

## Consecuencias aceptadas

- **Reintentos invisibles para la persona:** el servidor reintenta 408, 409, 429, 529, 5xx (y el 498 de Groq, capacidad agotada) y errores de conexión antes del primer evento, y espera un `retry-after` de hasta 10 s (en las evaluaciones, hasta 2 minutos), y la persona solo ve que tarda. En la conversación, los reintentos se paran en el primer evento que llega a la persona; después, un corte se muestra como corte y no se reintenta.
- **Límite de uso por coste estimado:** 0,25 USD al día por persona, compartidos entre propuestas y conversación, con reinicio a las 00:00 (Europe/Madrid). Se cobra después de cada llamada, con reintentos, correcciones, llamadas fallidas y cancelaciones a medias incluidas. Por eso el servidor no arranca si `RECIPES_MODEL` o `ADAPTATION_MODEL` nombran un modelo sin precio: su gasto no contaría.
- **Límites en memoria:** el límite por IP y el límite de uso por persona se pierden al reiniciar el servidor. Borrar la cookie reinicia el límite por persona; el límite por IP sigue acotando el abuso.
- **Perfil y favoritas por dispositivo:** el perfil de alergias, las favoritas y la lista de la compra viven en `localStorage` y se pierden al borrar los datos del sitio.
- Una respuesta solo de texto cortada por `max_tokens` se muestra como cortada.
- Lo que hay y lo que falta de una ficha adaptada se juzga solo con la ficha, sin la lista de ingredientes.
- Si cambia el perfil y la ficha actual choca con él, se oculta tras el aviso del Allergen Check.
- **El juez lleva sus propios reintentos:** el de Opus usa los del SDK (`maxRetries: 2`); el de Groq imita esa política, con el 498 incluido y un `retry-after` de hasta 60 s. El ADR 0006 da los reintentos al cliente de IA, pero el juez está fuera de la app y de su cliente de IA, así que esos reintentos no tocan a ninguna persona ni a sus trazas.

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
