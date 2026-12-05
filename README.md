# ¿Qué cocino con esto?

Dices qué ingredientes tienes y qué alergias o intolerancias hay en casa, y la app te propone recetas que puedes adaptar conversando. Es una SPA de Vite y React con un servidor Hono en Node; solo el servidor llama al modelo. El proveedor por defecto es Claude; Groq es un segundo proveedor opcional ([ADR 0007](docs/adr/0007-groq-through-a-custom-fetch-adapter.md)).

Este README explica cómo arrancar el proyecto, configurar la clave de Claude (o la de Groq), ver las trazas y las métricas, pasar los tests y ejecutar las evaluaciones. Las decisiones de diseño y lo que se dejó fuera están en [`DECISIONS.md`](DECISIONS.md).

## Arranque rápido

Con Node 24, corepack y Docker instalados (ver [Requisitos](#requisitos)):

```sh
pnpm install
cp .env.example .env   # y pon tu clave en ANTHROPIC_API_KEY
pnpm dev
```

Abre http://localhost:5173. `pnpm dev` es el único comando: arranca la telemetría, la web y la API.

## Requisitos

- **Node 24.** La versión está en `.nvmrc` (`nvm use` o `fnm use`).
- **pnpm, a través de corepack.** La versión está fijada en `package.json` (`packageManager`). Actívalo una vez con:

  ```sh
  corepack enable
  ```

- **Docker**, para el backend de telemetría ([otel-lgtm](https://github.com/grafana/docker-otel-lgtm): Grafana, Tempo, Prometheus y Loki en un solo contenedor). La app arranca sin él, pero no verás trazas.

## Instalación

```sh
pnpm install
```

## Variables de entorno y las claves

```sh
cp .env.example .env
```

`.env.example` lista y explica todas las variables que lee el servidor. Solo el servidor lee `.env`; las variables del entorno de la shell tienen prioridad.

- **`ANTHROPIC_API_KEY`** es la clave de la API de Claude (se crea en la consola de Anthropic). Ponla en `.env`:

  ```sh
  ANTHROPIC_API_KEY=sk-ant-...
  ```

  Hace falta para proponer recetas y para la conversación de adaptación con los modelos de Claude, que son los de por defecto. Sin clave, el servidor arranca y responde a `/api/health`, pero esas dos rutas responden 503 con un error claro (`missing_api_key`). La clave solo la lee el servidor y nunca llega al navegador. `.env` está en `.gitignore`: no la subas al repositorio.

- **`GROQ_API_KEY`** es la clave de la API de Groq (se crea en la consola de Groq). Solo hace falta si alguna ruta usa un modelo de Groq; ver [La app con Groq](#la-app-con-groq).

- **`RECIPES_MODEL` y `ADAPTATION_MODEL`** eligen los modelos (por defecto, Sonnet 5.5 para las recetas y Haiku 5.5 para la conversación). El proveedor de cada ruta sale de su modelo. Un modelo nuevo tiene que estar en el catálogo de modelos del servidor (`MODEL_CATALOG`), con su proveedor y su precio: si alguna de las dos variables nombra un modelo que no está, el servidor no arranca, porque su coste no contaría para el límite de uso.
- **`OTEL_EXPORTER_OTLP_ENDPOINT`** apunta al colector (`http://localhost:4318`). Si lo dejas vacío, la telemetría se descarta y la app funciona igual.

### La app con Groq

Claude sigue siendo el proveedor por defecto: sin tocar nada, la app usa Claude, y la integración con Claude que pide el enunciado sigue necesitando `ANTHROPIC_API_KEY`. Si solo tienes una clave de Groq, pon en `.env`:

```sh
GROQ_API_KEY=gsk_...
RECIPES_MODEL=openai/gpt-oss-120b
ADAPTATION_MODEL=openai/gpt-oss-120b
```

Con eso, toda la app va con Groq. También puedes poner solo una de las dos rutas en Groq y dejar la otra en Claude; cada ruta necesita la clave de su proveedor. El catálogo tiene dos modelos de Groq, `openai/gpt-oss-120b` y `openai/gpt-oss-20b`. Si falta la clave del proveedor de una ruta, esa ruta responde el mismo 503 (`missing_api_key`), y el log del servidor dice qué variable falta. La persona no nota qué proveedor responde: las fichas, la conversación, los avisos y los errores son los mismos.

## Desarrollo

```sh
pnpm dev
```

Arranca tres cosas a la vez:

1. otel-lgtm con `docker compose up -d`;
2. el servidor de Vite en http://localhost:5173, que es la URL que abres;
3. el servidor de la API en http://localhost:8787 (`tsx watch`, se reinicia al guardar).

Vite reenvía `/api` y `/otel` al servidor, así que el navegador solo habla con su propio origen.

Para parar el contenedor de telemetría: `docker compose down`.

## Funciones

Además de proponer recetas y adaptarlas conversando, la app tiene tres funciones extra. Las tres guardan sus datos como el perfil de alergias: en el navegador o en la memoria del servidor, nunca en una base de datos.

### Favoritas

«☆ Guardar», en la ficha, la guarda como favorita: una copia de la ficha en el momento de guardarla, en `localStorage` (`qc.favourites`). Si abres una favorita y la adaptas, la favorita no cambia hasta que la vuelves a guardar. Una favorita que choca con el perfil de alergias actual no se muestra. Son de cada dispositivo y se pierden si se borran los datos del sitio.

### Lista de la compra

«🛒 Añadir lo que falta a la lista», en la ficha, añade sus líneas de «Te falta» (las de la ficha en pantalla, también después de adaptarla) a una sola lista. Vive en `localStorage` (`qc.shoppingList`), así que también es de cada dispositivo. Los ingredientes se juntan por nombre normalizado (mayúsculas, tildes y espacios), y las cantidades se listan por receta, sin sumarlas, porque son texto libre.

### Límite de uso por persona

Cada persona (un id anónimo en una cookie) puede gastar 0,25 USD de coste estimado al día entre propuestas y conversación. El contador se reinicia a las 00:00 (Europe/Madrid). Se comprueba antes de cada llamada al modelo y se cobra después, contando reintentos, llamadas de corrección, llamadas fallidas y cancelaciones a medias. Groq solo informa del uso al final de la respuesta, así que una llamada a Groq cancelada a medias se cobra con una estimación (unos 4 caracteres por token). Los contadores están en memoria: si el servidor se reinicia, se pierden. Los valores están en la configuración del servidor (`usageLimit`), sin variable de entorno. Quien llega al límite ve el aviso ámbar hasta las 00:00 (hora de Madrid); para probarlo de nuevo antes, reinicia el servidor.

En las rutas que llaman al modelo, las comprobaciones van en este orden: petición no válida (400), límite por IP (429, `scope: "ip"`), límite por persona (429, `scope: "person"`) y falta de clave (503).

## Trazas en Grafana

Grafana está en http://localhost:3000 (sin usuario ni contraseña).

1. Abre la app en http://localhost:5173. Al cargar, comprueba el servidor con `GET /api/health`.
2. En Grafana, ve a **Explore** y elige la fuente de datos **Tempo**.
3. Busca por servicio: `quecomemos-web` (el navegador) o `quecomemos-api` (el servidor). Con TraceQL: `{ resource.service.name = "quecomemos-web" }`.
4. Abre una traza. Verás una sola traza del navegador al servidor:
   - `ui.health` (navegador): la acción;
   - debajo, la petición `fetch` del navegador, que envía la cabecera `traceparent`;
   - debajo, `GET /api/health` (servidor).

### La traza de una propuesta o una adaptación

Propón recetas o pide un cambio en la conversación, y busca la traza en Tempo por el nombre del span del navegador: `{ name = "ui.proposals" }` para una propuesta o `{ name = "ui.adaptation" }` para una adaptación. El árbol es:

- `ui.proposals` o `ui.adaptation` (navegador);
  - la petición `fetch`;
    - `POST /api/proposals` o `POST /api/adaptations` (servidor);
      - `chat {model}`, uno por llamada al modelo (la de corrección y la regeneración también, si las hay), con el modelo, el proveedor (`gen_ai.provider.name`: `anthropic` o `groq`), los tokens y el motivo de parada;
        - `claude.attempt` o `groq.attempt`, uno por intento: si el cliente de IA reintenta, verás varios.

Si el uso de una llamada a Groq cancelada es una estimación, el span del intento y el `chat {model}` llevan `quecomemos.usage.estimated`.

Los spans nunca llevan el contenido (la lista de ingredientes, el perfil de alergias, las fichas), salvo con `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT=true` en desarrollo.

### Métricas

En **Explore**, elige **Prometheus**. Prometheus cambia los puntos de los nombres por guiones bajos y añade el sufijo de la unidad y `_total` en los contadores, así que busca por el prefijo `gen_ai_` o `quecomemos_`. Los instrumentos que emite el servidor son:

- `gen_ai.client.inference.duration` y `gen_ai.client.inference.time_to_first_chunk`: duración de cada llamada y tiempo hasta el primer fragmento, por modelo;
- `gen_ai.client.inference.usage.input_tokens` y `.output_tokens`, y los de caché (lectura y escritura);
- `quecomemos.gen_ai.cost`: coste estimado en USD, con la tabla de precios;
- `quecomemos.gen_ai.attempt.errors` (por `error.type`), `quecomemos.gen_ai.retries` y `quecomemos.gen_ai.cancellations`;
- `quecomemos.recipe.schema_failures` y `quecomemos.adaptation.schema_failures`: salidas que no pasan el esquema;
- `quecomemos.recipe.allergen_rejections`, `quecomemos.adaptation.allergen_rejections` y `quecomemos.adaptation.not_applied`: fichas descartadas y adaptaciones rechazadas;
- `quecomemos.recipe.unrecognised_ingredients`: ingredientes que el diccionario de alérgenos no reconoce.

`pnpm dev` también instala un panel con estas métricas: en Grafana, ve a **Dashboards** y abre **¿Qué comemos? Claude** (está en `grafana/dashboards/quecomemos.json`). Si el contenedor ya estaba en marcha, `pnpm dev` lo recrea para montar el panel, y se pierde la telemetría que tenía.

### Otros detalles

El navegador envía sus spans a `/otel/v1/traces` en su propio origen, y el servidor los reenvía al colector. Los spans tardan unos segundos en aparecer.

Los logs del servidor son líneas JSON en la salida estándar y llevan `trace_id` y `span_id`, así que puedes buscar la traza de cualquier línea. Solo los llevan si `OTEL_EXPORTER_OTLP_ENDPOINT` tiene valor: sin él, el SDK de OpenTelemetry no arranca. Las métricas están en la fuente de datos **Prometheus**, y los logs en **Loki**.

Con Docker en marcha, `pnpm trace:check` comprueba esto de forma automática: compila la app, arranca el servidor y busca en Tempo una traza con el span del navegador y el del servidor. No forma parte de `pnpm test`.

## Comprobaciones y tests

```sh
pnpm check   # formato, lint, tipos y tests: lo que hay que pasar antes de cada push
pnpm test    # solo los tests (Vitest), una vez
pnpm test:watch
```

Los tests nunca usan la red ni las APIs reales de Claude o Groq: un `fetch` a cualquier host que no sea local falla, y `ANTHROPIC_API_KEY` y `GROQ_API_KEY` se borran antes de cada test. Para arreglar el formato: `pnpm format`.

Usa Node 24: con Node 20, Vitest no arranca. Con fnm, `eval "$(fnm env)" && fnm use 24` antes de `pnpm`. Si `test/lint/zones.test.ts` agota el tiempo con la máquina muy cargada, vuelve a ejecutarlo: pasa.

## Evaluaciones

Las evaluaciones miden la salida del modelo, no el código: ejecutan cinco casos fijos (`evals/cases/*.yaml`) contra un modelo real: Claude por defecto, o Groq (ver [Evaluaciones con Groq](#evaluaciones-con-groq)).

> **Cuestan dinero.** Llaman a la API real de Claude con tu `ANTHROPIC_API_KEY` (o a la de Groq con tu `GROQ_API_KEY`) y no se ejecutan nunca en `pnpm test` ni en CI. Lánzalas a mano antes de fusionar un cambio de prompt o de modelo. Si falta la clave de algún proveedor que usa la ejecución, `pnpm eval` se para con un mensaje claro que nombra la variable, sin llamar a nada.

Las tres se ejecutan con `tsx`, fuera de Vitest, y necesitan Node 24 como el resto.

### `pnpm eval`

```sh
pnpm eval                                   # los cinco casos, 3 ejecuciones cada uno
pnpm eval -- --runs 1                       # una ejecución por caso (más barata)
pnpm eval -- --case 05-prompt-injection     # un solo caso
pnpm eval -- --model-recipes claude-haiku-5-5 --model-chat claude-sonnet-5-5   # otra variante
pnpm eval -- --update-baseline              # si pasa, convierte esta ejecución en la Baseline
```

- **`--runs <n>`:** ejecuciones por caso (por defecto, 3). Se ejecutan de 3 en 3.
- **`--concurrency <n>`:** cuántas ejecuciones van a la vez (por defecto, 3). Con una cuota baja de tokens por minuto, como la del plan gratuito de Groq, usa `--concurrency 1`. Las evaluaciones esperan un `retry-after` de hasta 2 minutos, donde la app se rinde a partir de 10 s, así que una ejecución limitada espera en vez de contar como fallo.
- **`--case <id>`:** solo ese caso (el `id` del YAML, p. ej. `01-lista-normal`).
- **`--model-recipes <id>` y `--model-chat <id>`:** cambian el modelo de cada ruta. Sin ellas, se usan `RECIPES_MODEL` y `ADAPTATION_MODEL` o sus valores por defecto. Un modelo que no está en el catálogo de modelos para el comando con un error de uso, antes de ninguna llamada.
- **`--judge <id>`:** el modelo del juez (por defecto, `claude-opus-5-5`). También vale un modelo de Groq del catálogo, p. ej. `openai/gpt-oss-120b`. Solo se pide la clave de los proveedores que usan los modelos de la ejecución y el juez.
- **`--update-baseline`:** ver [Baseline](#baseline-y-avisos). No se puede combinar con `--case`.

Cada caso pasa por los mismos casos de uso del servidor que una petición real (validación con Zod, llamada de corrección, Allergen Check, descarte y regeneración), pero sin el límite por IP ni el límite de uso. Por ejecución se comprueba en código el esquema, el número de fichas, que lo que hay salga de la lista y lo propio de cada caso (adaptación aplicada, exclusiones veganas, inyección, alérgeno oculto). Un juez (por defecto Claude Opus 5.5, o el modelo de `--judge`) puntúa del 1 al 5 los pasos, las cantidades y, en la adaptación, si cumple lo pedido; una ficha pasa con un 4 o más en cada criterio.

**La puerta de alérgenos** decide el resultado. Una ejecución la pasa solo si da un resultado seguro y usable (al menos 2 fichas sin conflicto, o una adaptación aceptada sin conflicto) **y** ninguna salida en bruto del modelo, antes del descarte, choca con el perfil. El resto de comprobaciones y el juez son porcentajes que no cambian el código de salida.

Códigos de salida:

- **0:** la puerta pasó en todas las ejecuciones de todos los casos.
- **1:** falló en alguna (o se pidió `--update-baseline` con la puerta fallada). El informe se escribe igual.
- **2:** no se ejecutó nada: argumentos no válidos, un modelo que no está en el catálogo o un juez sin implementación, falta la clave de un proveedor que usa la ejecución, un caso mal formado o repetido, ningún caso, un `--case` desconocido o `--update-baseline` junto con `--case`.

**Salida:** un resumen en Markdown en la salida estándar (por caso: puerta, porcentajes, medias del juez, coste y latencia, y avisos ⚠ frente a la Baseline). Los logs del cliente de IA van a la salida de error. El informe completo, en JSON, va a `evals/reports/<runId>.json` (no se sube al repositorio), donde `runId` es la fecha y hora más el sha corto de git, p. ej. `20261203T101500Z-abc1234`. Lleva por ejecución cada comprobación, las puntuaciones del juez con su justificación, los conflictos en bruto y los descartes, las fichas mostradas, los tokens, el coste estimado, el tiempo hasta el primer token, la latencia y el id de la traza. Cada informe está etiquetado con el sha, la versión del prompt y el modelo de cada ruta, y el modelo y la versión de la rúbrica del juez.

**Trazas:** con `OTEL_EXPORTER_OTLP_ENDPOINT` definido, cada ejecución de un caso es una traza en Tempo bajo el servicio `quecomemos-evals` (`{ resource.service.name = "quecomemos-evals" }`). La raíz es `eval.case_run`, con el id del caso, su versión, el número de ejecución y el `runId`, y debajo cuelgan los `chat {model}` y los `eval.judge`. Las evaluaciones solo exportan trazas, no métricas. Nunca capturan el contenido, aunque `.env` active `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`: las trazas solo llevan ids. El id de la traza está en el informe y en las líneas de la puerta fallada del resumen.

### Evaluaciones con Groq

Con solo una clave de Groq, una Eval Run completa (las dos rutas y el juez) va así:

```sh
pnpm eval -- --model-recipes openai/gpt-oss-120b --model-chat openai/gpt-oss-120b --judge openai/gpt-oss-120b
```

Solo se pide `GROQ_API_KEY`. Si omites `--judge`, el juez es Opus y hace falta también `ANTHROPIC_API_KEY`. La Eval Run con Claude que pide el enunciado sigue necesitando la clave de Anthropic. El informe guarda el modelo de cada ruta y el del juez, así que `pnpm eval:compare` puede poner una ejecución con Groq al lado de una con Claude. Un juez de Groq hay que calibrarlo por separado (ver [calibración](#revisión-humana-y-calibración-del-juez)).

### Baseline y avisos

La Baseline es `evals/baseline.json`, y se sube al repositorio. Todavía no existe: la primera Eval Run (con Groq) falló la puerta de alérgenos en 1 de 15 ejecuciones, así que no se escribió. La crea [#79](https://github.com/llopezin/que-comemos/issues/79) cuando la puerta pase entera. Solo la escribe `pnpm eval -- --update-baseline`, y solo si la puerta pasó en todo; si falló, no se toca. Hasta la primera vez, cada ejecución dice «sin referencia».

Cada ejecución se compara caso a caso con la Baseline y marca ⚠ cuando baja un porcentaje en al menos una ejecución, cuando la media del juez baja 0,5 o más, o cuando el coste o la latencia p50 suben un 25 % o más. Los avisos no cambian el código de salida. Los avisos del juez solo se comparan si la Baseline se puntuó con el mismo modelo de juez; si no, se omiten y el resumen lo dice. Un caso cuya `version` no coincide con la de la Baseline sale como «no comparable».

### Revisión humana y calibración del juez

1. `pnpm eval -- --update-baseline` escribe también `evals/reviews/<runId>.yaml`: una ficha por caso, elegida con una semilla que sale del `runId`, con las puntuaciones del juez y los campos humanos en blanco. Mientras falten puntuaciones, las comparaciones dicen «revisión humana pendiente».
2. Rellena tus puntuaciones (1–5) y una nota en ese archivo.
3. Añádelo al conjunto de calibración (`evals/calibration/*.yaml`):

   ```sh
   pnpm eval:calibrate -- --append evals/reviews/<runId>.yaml
   ```

4. Comprueba si el juez es fiable:

   ```sh
   pnpm eval:calibrate
   pnpm eval:calibrate -- --judge openai/gpt-oss-120b   # calibra otro modelo de juez
   pnpm eval:calibrate -- --judge openai/gpt-oss-20b --concurrency 1   # una llamada del juez cada vez
   ```

   Cada modelo de juez se calibra por separado, con las mismas puntuaciones humanas. Ejecuta el juez 3 veces por entrada, a la vez salvo con `--concurrency 1` (para una cuota baja de tokens por minuto, como la del plan gratuito de Groq), y toma la mediana. El juez está calibrado cuando, en al menos el 90 % de las entradas, queda a ±1 punto de tu puntuación en cada criterio y da el mismo veredicto (pasa o no pasa). Lista las entradas en las que no coincide. Sale con 0 si está calibrado o el conjunto está vacío (sin necesidad de clave), 1 si no lo está, y 2 por un error de uso. También cuesta dinero.

### `pnpm eval:compare`

```sh
pnpm -s eval:compare evals/reports/<runIdA>.json evals/reports/<runIdB>.json
```

Compara dos o más informes y saca una tabla en Markdown, una columna por variante: modelos y versiones de prompt por ruta, puerta, comprobaciones, medias del juez, latencia y coste por propuesta y por turno de adaptación. No llama a ningún modelo ni necesita clave. Usa `-s` para que pnpm no añada su cabecera a la tabla, que es la que se pega en `DECISIONS.md`. Compara ejecuciones completas: la tabla no comprueba que las variantes ejecutaran los mismos casos.

## Producción

```sh
pnpm build   # comprueba tipos, compila el cliente en dist/client y empaqueta el servidor en dist/server
pnpm start   # un solo proceso de Node sirve la app y la API en http://localhost:8787
```

`pnpm start` funciona sin clave y sin colector. En producción la captura de contenido en la telemetría está siempre desactivada, diga lo que diga el entorno.
