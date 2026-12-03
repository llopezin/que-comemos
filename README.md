# ¿Qué cocino con esto?

Dices qué ingredientes tienes y qué alergias o intolerancias hay en casa, y la app te propone recetas que puedes adaptar conversando. Es una SPA de Vite y React con un servidor Hono en Node; solo el servidor llama a Claude.

Esta es la versión 1 del README: cómo arrancar el proyecto, ver las trazas y pasar las comprobaciones.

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

## Variables de entorno y la clave de Claude

```sh
cp .env.example .env
```

`.env.example` lista y explica todas las variables que lee el servidor. Solo el servidor lee `.env`; las variables del entorno de la shell tienen prioridad.

- **`ANTHROPIC_API_KEY` no hace falta para arrancar.** Sin clave, el servidor arranca y responde a `/api/health`. Solo la necesitarás cuando haya funciones que llamen a Claude: en ese momento, si falta, el servidor devuelve un error claro (`missing_api_key`). La clave nunca llega al navegador.
- **`OTEL_EXPORTER_OTLP_ENDPOINT`** apunta al colector (`http://localhost:4318`). Si lo dejas vacío, la telemetría se descarta y la app funciona igual.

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

## Trazas en Grafana

Grafana está en http://localhost:3000 (sin usuario ni contraseña).

1. Abre la app en http://localhost:5173. Al cargar, comprueba el servidor con `GET /api/health`.
2. En Grafana, ve a **Explore** y elige la fuente de datos **Tempo**.
3. Busca por servicio: `quecomemos-web` (el navegador) o `quecomemos-api` (el servidor). Con TraceQL: `{ resource.service.name = "quecomemos-web" }`.
4. Abre una traza. Verás una sola traza del navegador al servidor:
   - `ui.health` (navegador): la acción;
   - debajo, la petición `fetch` del navegador, que envía la cabecera `traceparent`;
   - debajo, `GET /api/health` (servidor).

El navegador envía sus spans a `/otel/v1/traces` en su propio origen, y el servidor los reenvía al colector. Los spans tardan unos segundos en aparecer.

Los logs del servidor son líneas JSON en la salida estándar y llevan `trace_id` y `span_id`, así que puedes buscar la traza de cualquier línea. Solo los llevan si `OTEL_EXPORTER_OTLP_ENDPOINT` tiene valor: sin él, el SDK de OpenTelemetry no arranca. Las métricas están en la fuente de datos **Prometheus**, y los logs en **Loki**.

Con Docker en marcha, `pnpm trace:check` comprueba esto de forma automática: compila la app, arranca el servidor y busca en Tempo una traza con el span del navegador y el del servidor. No forma parte de `pnpm test`.

## Comprobaciones y tests

```sh
pnpm check   # formato, lint, tipos y tests: lo que hay que pasar antes de cada push
pnpm test    # solo los tests (Vitest), una vez
pnpm test:watch
```

Los tests nunca usan la red ni la API real de Claude: un `fetch` a cualquier host que no sea local falla, y `ANTHROPIC_API_KEY` se borra antes de cada test. Para arreglar el formato: `pnpm format`.

## Producción

```sh
pnpm build   # comprueba tipos, compila el cliente en dist/client y empaqueta el servidor en dist/server
pnpm start   # un solo proceso de Node sirve la app y la API en http://localhost:8787
```

`pnpm start` funciona sin clave y sin colector. En producción la captura de contenido en la telemetría está siempre desactivada, diga lo que diga el entorno.
