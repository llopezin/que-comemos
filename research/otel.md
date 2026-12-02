# OpenTelemetry instrumentation for the chosen stack

Research for issue #5 ("OpenTelemetry instrumentation for the chosen stack"). It answers how the decided stack meets the brief's observability section with OpenTelemetry. The stack is a Vite + React SPA, a Hono server on Node 24, and `@anthropic-ai/sdk` 1.16.0 on the server.

- **Researched:** 2026-12-02. Every "current" claim is **as of 2026-12-02**.
- **OTel JS (core):** code read at [`c6affab`](https://github.com/open-telemetry/opentelemetry-js/tree/c6affabfca28258cddacf40bb7c5cc05761184ab) (tag `experimental/v0.301.2`, the 3.1.1 / 0.301.2 release).
  - A new release (stable **3.1.2**, experimental **0.302.0**) was being published on the research date.
  - npm `gitHead` for it is [`612ab77`](https://github.com/open-telemetry/opentelemetry-js/commit/612ab77be06833732005165ed9184329dbfec6cd).
  - Its git tags were not yet pushed, and `@opentelemetry/instrumentation-http` was still at 0.301.2 on npm.
  - Line links point at `c6affab`.
- **OTel JS contrib:** [`fc3b13e`](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/fc3b13eb41e9512fb0d769b431583f90b5ef8326) (npm `gitHead` of `instrumentation-anthropic` 0.2.0 and `instrumentation-pino` 0.71.0) and [`501b1e6`](https://github.com/open-telemetry/opentelemetry-js-contrib/tree/501b1e6b5640ba5003aeadba317c9d11b941e44e) (`instrumentation-undici` 0.35.1).
- **Semantic conventions:** core [`v1.45.0`](https://github.com/open-telemetry/semantic-conventions/tree/v1.45.0) (`fb30ca1`). **GenAI conventions moved to a separate repo.** They are read at [`semantic-conventions-genai` v0.1.0](https://github.com/open-telemetry/semantic-conventions-genai/tree/v0.1.0) (`d0e74ba`, 2026-11-21), which "Depends on semantic-conventions v1.45.0" ([CHANGELOG](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/CHANGELOG.md)).
- **Anthropic SDK:** `@anthropic-ai/sdk` 1.16.0 at [`a99a944`](https://github.com/anthropics/anthropic-sdk-typescript/tree/a99a9446e88658e2e5524e6719875ee1498412c1) (tag `sdk-v1.16.0`), the same pin as `research/claude-ts-sdk.md`.
- **Hono:** `hono` 4.13.23 at [`v4.13.23`](https://github.com/honojs/hono/tree/v4.13.23) (`717dc17`). `@hono/otel` 1.4.1 has no git tag. It is read at [`091f15c`](https://github.com/honojs/middleware/tree/091f15c91d1fd2241c91a73fef42e4af5f3dd6b7/packages/otel), the commit that set `"version": "1.4.1"` in `packages/otel/package.json` (found with `git log -S`).
- **otel-lgtm:** [`grafana/docker-otel-lgtm` v0.41.2](https://github.com/grafana/docker-otel-lgtm/tree/v0.41.2) (`42823ea`). Docker Hub tag `0.41.2` was pushed 2026-11-27.
- **opentelemetry.io docs:** [`2c8f738`](https://github.com/open-telemetry/opentelemetry.io/tree/2c8f7381c7157bdad346a11baf16499812bd833c/content/en/docs/languages/js).
- **Scratch test (2026-12-02):** I ran Node v24.15.0 + tsx with the exact versions above, against a fake Anthropic SSE server. Results are marked **[tested]**. Items with no primary source are marked **[unverified]**.

## Summary

| Question | Answer |
|---|---|
| Node setup | `@opentelemetry/sdk-node` (`NodeSDK`) with explicit exporters, `HttpInstrumentation` only, plus manual spans and metrics around Claude. Skip `auto-instrumentations-node`. |
| Trace packages | **`sdk-trace-node`, `sdk-trace-web` and `sdk-trace-base` were removed in OTel JS 3.0.** Use `@opentelemetry/sdk-trace` ([migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/doc/3.x/migration-guide.md#L576)). `@opentelemetry/api-logs` was folded into `@opentelemetry/api` 1.10. |
| ESM + tsx | `HttpInstrumentation` needs the import-in-the-middle hook. Load `module.register('@opentelemetry/instrumentation/hook.mjs')` and then the SDK file, both via `--import`. **[tested]** Without the hook, no server span is created. |
| `traceparent` | Browser `instrumentation-fetch` injects it on same-origin requests by default. `HttpInstrumentation` and `@hono/otel` both call `propagation.extract` themselves. No manual extract is needed. **[tested]** |
| Hono | `@hono/otel` exists, but it **ends the server span before an SSE stream finishes**. Use `HttpInstrumentation`, which ends at response `close`, plus a 3-line middleware that sets `http.route`. **[tested]** |
| Anthropic SDK | 1.16.0 has **built-in OTel tracing, on by default** once a global tracer provider exists. The contrib `@opentelemetry/instrumentation-anthropic` does not patch SDK ≥0.134. Recommendation: `openTelemetry: false` and manual GenAI spans, because the built-in span cannot carry our attributes or reasons (see §4.4). |
| GenAI semconv | All `gen_ai.*` attributes, metrics and events are **Development** (not stable). The prompt's metric names are outdated. Use `gen_ai.client.inference.duration`, `gen_ai.client.inference.time_to_first_chunk` and the `gen_ai.client.inference.usage.*` counters. `OTEL_SEMCONV_STABILITY_OPT_IN` guidance for GenAI was removed. |
| Retries | `maxRetries: 0` plus our own loop. Use one `chat {model}` CLIENT span per logical call, covering all retries per semconv, with one child span per attempt. |
| Logs | pino + `@opentelemetry/instrumentation-pino` handles correlation and OTLP sending. The JS Logs API/SDK are **Stable** in 3.x. |
| Content | GenAI content is opt-in (`OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`, default `NO_CONTENT`). The http and fetch instrumentations capture no headers or bodies by default. Watch `url.full`, exception messages, `baggage` and the Allergy Profile inside the system prompt. |
| otel-lgtm | `grafana/otel-lgtm:0.41.2`. OTLP gRPC on 4317, HTTP on 4318, Grafana on 3000. Its collector already allows CORS from `http://*`. |

---

## 0. The brief: observability requirements (verbatim)

Source: the brief (Claude Doc `TvjYydXZ1YGAXmC4xqDFGZ`, revision 39, read 2026-12-02), section "Observabilidad con OpenTelemetry".

> Tiene que ser posible saber en todo momento qué ha pasado en cada petición, cuánto ha costado y dónde se ha ido el tiempo. Para eso, la app se instrumenta con OpenTelemetry: trazas, métricas y logs, correlacionados entre sí.

**Trazas**

> - Una traza por cada acción de la persona usuaria, propagada desde el navegador al servidor con la cabecera estándar `traceparent`.
> - Un span por cada paso relevante. Cada intento de llamada a Claude es un span propio, para que los reintentos se vean:
>
> ```
> POST /recetas
> ├─ validar_entrada
> ├─ claude.messages            (intento 1 → 429)
> ├─ claude.messages            (intento 2 → ok)
> ├─ validar_esquema
> ├─ comprobar_alergenos
> └─ stream_al_navegador
> ```
>
> - Sigue las convenciones semánticas de OpenTelemetry para IA generativa (atributos `gen_ai.*`: modelo, tokens de entrada y salida, motivo de finalización). Añade atributos propios: versión del prompt, número de intento y coste estimado.
> - Una cancelación o un error a mitad de stream queda marcado en el span, con su motivo.
> - **Privacidad:** por defecto, los spans no guardan el texto de los prompts ni de las respuestas, ni las alergias. Si se quiere capturar contenido para depurar, se activa de forma explícita en configuración y nunca en producción.

**Métricas**

> | Métrica | Tipo | Para qué sirve |
> |---|---|---|
> | Duración de las llamadas a Claude | Histograma | Latencia p50/p95 por modelo |
> | Tiempo hasta el primer token | Histograma | La espera que nota quien usa la app |
> | Tokens consumidos (entrada y salida) | Contador | Consumo y límite de cuota |
> | Coste estimado | Contador | Gasto acumulado por día y por modelo |
> | Errores por tipo (429, 5xx, timeout…) | Contador | Salud del proveedor |
> | Reintentos | Contador | Presión sobre la cuota |
> | Respuestas que no cumplen el esquema | Contador | Calidad del prompt y del modelo |
> | Cancelaciones | Contador | Respuestas demasiado lentas o poco útiles |
> | Recetas descartadas por alergias | Contador | Fallos del modelo que habrían llegado a la persona |

**Logs**

> - En JSON estructurado, con `trace_id` y `span_id` en cada línea para saltar del log a la traza.
> - Nunca contienen la clave de API ni datos de salud.

**Entorno local**

> - Exporta por OTLP, de forma que cambiar de backend sea solo configuración.
> - Incluye un `docker-compose` que levante un backend de observabilidad local (por ejemplo, Jaeger para trazas o la imagen `grafana/otel-lgtm` para todo junto). Con un solo comando debe poder verse una traza completa y las métricas principales.
> - Opcional: un panel de Grafana con las métricas de la tabla, incluido en el repositorio.

Related lines elsewhere in the brief:

> Mide los tokens y el coste de cada petición, y hazlos visibles en las métricas (ver «Observabilidad»). *(Coste y operación)*

> Cada ejecución queda etiquetada con la versión del prompt y el modelo, también en las trazas de OpenTelemetry, para poder revisar los casos fallidos. *(Evaluaciones)*

> Cada acción genera una traza completa, del navegador a Claude, con un span por intento. · Las métricas de latencia, tokens, coste y errores se ven en el backend local de observabilidad. · Ni las trazas ni los logs contienen la clave ni datos de salud. *(criterios de terminado)*

---

## 1. Node SDK setup and packages

### 1.1 Current versions (`npm view <pkg> dist-tags.latest`, 2026-12-02)

| Package | Version | Role |
|---|---|---|
| `@opentelemetry/api` | 1.10.0 | API (traces, metrics, **logs**) |
| `@opentelemetry/sdk-node` | 0.302.0 | `NodeSDK`: wires providers, exporters, propagator, instrumentations |
| `@opentelemetry/sdk-trace` | 3.1.2 | Trace SDK (replaces `sdk-trace-base`/`-node`/`-web`) |
| `@opentelemetry/sdk-metrics` | 3.1.2 | Metrics SDK |
| `@opentelemetry/sdk-logs` | 3.1.2 | Logs SDK (stable) |
| `@opentelemetry/resources` | 3.1.2 | `resourceFromAttributes` |
| `@opentelemetry/core` | 3.1.2 | `W3CTraceContextPropagator`, `getRPCMetadata` |
| `@opentelemetry/exporter-trace-otlp-proto` | 0.302.0 | OTLP http/protobuf traces |
| `@opentelemetry/exporter-metrics-otlp-proto` | 0.302.0 | OTLP http/protobuf metrics |
| `@opentelemetry/exporter-logs-otlp-proto` | 0.302.0 | OTLP http/protobuf logs |
| `@opentelemetry/exporter-trace-otlp-http` | 0.302.0 | OTLP http/json traces (browser) |
| `@opentelemetry/instrumentation` | 0.302.0 | `registerInstrumentations`, `hook.mjs` |
| `@opentelemetry/instrumentation-http` | 0.301.2 | Node `http` server/client spans |
| `@opentelemetry/instrumentation-undici` | 0.35.1 | Node `fetch`/undici client spans (optional) |
| `@opentelemetry/instrumentation-fetch` | 0.302.0 | Browser `fetch` spans |
| `@opentelemetry/instrumentation-pino` | 0.71.0 | pino correlation + log sending |
| `@opentelemetry/semantic-conventions` | 1.45.0 | Stable constants (see §4.6 for GenAI) |
| `@hono/otel` | 1.4.1 | Hono middleware (not recommended, see §3.2) |
| `@opentelemetry/instrumentation-anthropic` | 0.2.0 | No-op for SDK ≥0.134 (see §4.4) |
| `@traceloop/instrumentation-anthropic` | 0.27.0 | OpenLLMetry. Depends on `@opentelemetry/core ^2` and `instrumentation ^0.203` (2.x line) |

- **Do not install** `@opentelemetry/sdk-trace-node`, `sdk-trace-web`, `sdk-trace-base` or `api-logs`. npm still serves their 2.12.x / 0.223.x versions, but they are the 2.x line.
  - "The SDK 2.x packages declare a peer dependency on `@opentelemetry/api` below 1.10.0, so they cannot be installed together with `@opentelemetry/api@1.10.0`" ([3.x migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/doc/3.x/migration-guide.md)).
  - `sdk-node` 0.301.x and later depends on `sdk-trace` 3.x and peers on `@opentelemetry/api >=1.10.0 <1.11.0` (`npm view`).
- **3.x requires Node `>=22.15.0`** and ships dual CJS/ESM with an `exports` map. Deep imports fail ([CHANGELOG 3.0.0](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/CHANGELOG.md)). Node 24 LTS is fine.
- **Signal status.** Tracing, Metrics and Logs are all Stable for both the API and the SDK ([README "Feature Status"](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/README.md#L231-L237)). The "experimental" 0.30x packages (exporters, `sdk-node`, instrumentations) are versioned as unstable.
- **Traceloop/OpenLLMetry** is pinned to the 2.x line (`@opentelemetry/instrumentation ^0.203.0`, `@opentelemetry/core ^2.0.1`), so it does not fit an API 1.10 / SDK 3.x install. Its support for `@anthropic-ai/sdk` 1.16 was not checked **[unverified]**. It also isn't needed (§4.4).

### 1.2 `NodeSDK` vs manual providers

- `NodeSDK` reads the standard env vars. For each signal it sets up an OTLP exporter with protocol **`http/protobuf`** by default when no exporter or processor is passed ([sdk-node README](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-sdk-node/README.md)). The env vars:
  - `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER` (default `otlp`).
  - `OTEL_EXPORTER_OTLP_PROTOCOL` (default `http/protobuf`).
  - `OTEL_METRIC_EXPORT_INTERVAL` (default **60000** ms).
  - `OTEL_SDK_DISABLED`.
- Without `NodeSDK`, the 3.x manual path is `new TracerProvider(...)` + `trace.setGlobalTracerProvider` + `context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())` + `propagation.setGlobalPropagator(...)`. This replaces `NodeTracerProvider#register()` ([migration guide L576](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/doc/3.x/migration-guide.md#L576)). Metrics and logs need the same treatment.
- **Recommendation: `NodeSDK`.** It is less code, and switching backend is configuration only, which the brief asks for.
  - 3.x removed the singular options. Use `spanProcessors`, `metricReaders` and `logRecordProcessors` (arrays) ([migration guide, sdk-node section](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/doc/3.x/migration-guide.md)).
  - Processors and readers take an options object, e.g. `new BatchSpanProcessor({ exporter })`. This is the `constructor(options)` signature in `@opentelemetry/sdk-trace` 3.1.1 typings **[tested]**.

### 1.3 Exporters: http/protobuf vs gRPC

- Use **http/protobuf** (`*-otlp-proto`) on the server. It is the SDK default, and otel-lgtm accepts it on 4318 (§9).
- gRPC (`*-otlp-grpc`, 4317) adds `@grpc/grpc-js` and gives nothing here.
- The browser uses `exporter-trace-otlp-http` (JSON over `fetch`/`sendBeacon`) **[unverified: transport detail]**.

### 1.4 Which instrumentations, and is auto-instrumentation needed?

**No.** `auto-instrumentations-node` pulls in dozens of instrumentations (fs, dns, net, pg, …; see `npm view @opentelemetry/auto-instrumentations-node dependencies`). Only these are useful here:

| Need | Source | Needs ESM hook? |
|---|---|---|
| Server span per request, `traceparent` extract, `http.server.request.duration` | `HttpInstrumentation` | **Yes**. **[tested]** Without the hook, no server span and no extraction. |
| Claude call spans, GenAI attributes, metrics | Manual code (§4) | No |
| HTTP span per attempt to api.anthropic.com | `UndiciInstrumentation` (optional) | No: it uses `diagnostics_channel` ([README "Observations"](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/501b1e6b5640ba5003aeadba317c9d11b941e44e/packages/instrumentation-undici/README.md)) |
| Log correlation + OTLP logs | `PinoInstrumentation` | Yes (module patching) |

- **Does undici capture the SDK's fetch?** Yes **[tested]**.
  - The SDK uses the global `fetch` by default ([shims.ts L11-L14](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/shims.ts#L11-L14)), and `UndiciInstrumentation` instruments "Node.js global `fetch`".
  - In the test, an undici `POST` CLIENT span appeared for `/v1/messages`, as a child of whatever span was active.
  - The span ends at `undici:request:trailers`, i.e. after the full body ([README](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/501b1e6b5640ba5003aeadba317c9d11b941e44e/packages/instrumentation-undici/README.md)), so it covers the whole Claude stream.
  - It is optional. It adds an HTTP span per attempt but no GenAI data.
- **Hono instrumentation.** There is no OTel-contrib Hono instrumentation. `@hono/otel` is a Hono middleware (honojs/middleware). See §3.2 for why it does not fit SSE.

### 1.5 Loading order under ESM, tsx and tsup

The primary sources:

- "If your application is written in JavaScript as ESM, or compiled to ESM from TypeScript, then a loader hook is required to properly patch instrumentation." The hook is `@opentelemetry/instrumentation/hook.mjs` ([esm-support.md](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/doc/esm-support.md)).
- "To use `tsx` to run the uncompiled TypeScript code as ESM, the `--import` flag must be used" (same doc, and [opentelemetry.io nodejs.md L227-L235](https://github.com/open-telemetry/opentelemetry.io/blob/2c8f7381c7157bdad346a11baf16499812bd833c/content/en/docs/languages/js/getting-started/nodejs.md#L227-L235): `npx tsx --import ./instrumentation.ts app.ts`).
- The doc says the recommendation "will change to … Node.js's newer `module.register(...)`". Node 24 prints an `ExperimentalWarning` for `--experimental-loader` that suggests exactly that **[tested]**.

What worked **[tested]**:

```js
// src/server/otel-register.mjs  (must load before telemetry.ts)
import { register } from 'node:module';
register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
```

```sh
# dev (tested with plain `tsx`; `tsx watch` with --import not tested)
tsx watch --import ./src/server/otel-register.mjs --import ./src/server/telemetry.ts src/server/index.ts
# prod (tsup output)
node --import ./dist/otel-register.mjs --import ./dist/telemetry.js dist/server.js
```

- With only `--import ./telemetry.ts`, the `HttpInstrumentation` server span never appeared and `trace.getActiveSpan()` in the Hono handler was `undefined` **[tested]**.
- With the register file, the result was a SERVER span whose parent was the incoming `traceparent`, and it was active in the handler **[tested]**.
- **Bundling caveat.** Instrumentations "hook the `require` call or `import` statement", so instrumented modules must "not [be] included in a bundle" ([instrumentation README "Limitations"](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation/README.md)).
  - `node:http` is a builtin and never bundled, so `HttpInstrumentation` survives tsup.
  - `pino` must stay external. tsup externalizes `dependencies` by default **[unverified: tsup docs not in scope]**. Keep `pino` in `dependencies`.
  - Build `telemetry.ts` and `otel-register.mjs` as separate tsup entries so they load before the app bundle.

---

## 2. Browser setup

Status: "Client instrumentation for the browser is **experimental** and mostly **unspecified**" ([opentelemetry.io browser warning](https://github.com/open-telemetry/opentelemetry.io/blob/2c8f7381c7157bdad346a11baf16499812bd833c/content/en/docs/languages/js/_includes/browser-instrumentation-warning.md)). `instrumentation-fetch` is a 0.x package.

### 2.1 Minimal setup (3.x API)

`WebTracerProvider` → `TracerProvider` from `@opentelemetry/sdk-trace`, with manual registration and the `StackContextManager` ([migration guide L617](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/doc/3.x/migration-guide.md#L617)).

```ts
// src/client/telemetry.ts
import { context, propagation, trace } from '@opentelemetry/api';
import { TracerProvider, BatchSpanProcessor, StackContextManager } from '@opentelemetry/sdk-trace';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { registerInstrumentations } from '@opentelemetry/instrumentation';

const provider = new TracerProvider({
  resource: resourceFromAttributes({ 'service.name': 'quecomemos-web' }),
  spanProcessors: [new BatchSpanProcessor({
    exporter: new OTLPTraceExporter({ url: `${location.origin}/otel/v1/traces` }),
  })],
});
trace.setGlobalTracerProvider(provider);
context.setGlobalContextManager(new StackContextManager().enable());
propagation.setGlobalPropagator(new W3CTraceContextPropagator()); // no baggage
registerInstrumentations({
  instrumentations: [new FetchInstrumentation({
    ignoreUrls: [/\/otel\/v1\//],   // don't trace the exporter's own requests
    ignoreNetworkEvents: true,
  })],
});
```

- **Vite resolution.** 3.x selects the browser build through the `imports`/`exports` conditions. Vite non-SSR builds get the browser implementation ([migration guide "Bundler requirements"](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/doc/3.x/migration-guide.md)).
- **One trace per user action.** `StackContextManager` only carries context synchronously. To group work under one action:
  1. Start a `ui.recipes.generate` span with `tracer.startActiveSpan(...)`.
  2. Call `fetch` synchronously inside the callback, so the fetch span becomes its child and the injected `traceparent` carries the action's trace.
  3. End the action span when the SSE reader finishes or is aborted.

  This follows from fetch reading `context.active()` at call time ([fetch.ts](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-fetch/src/fetch.ts)) **[unverified in a browser]**.

### 2.2 Streamed responses: when the fetch span ends

- The instrumentation **clones the response and reads the clone to the end**. It ends the span when the clone reports `done` ([fetch.ts L395-L428](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-fetch/src/fetch.ts#L395-L428)). For an SSE response, **the span covers the whole stream**.
- If the read rejects (for example on `AbortController.abort()`), it calls `endSpanOnError` with `status: error.status || 0`. Error status is only set for `status >= 400` ([fetch.ts L306-L315](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-fetch/src/fetch.ts#L306-L315)).
  - So **an aborted stream is left with status unset and no reason**.
  - Record the reason on our own `ui.*` span (§6).

### 2.3 `propagateTraceHeaderCorsUrls`

**Not needed when same-origin.** `shouldPropagateTraceHeaders` returns `true` when `parsedSpanUrl.origin === getOrigin()`, and consults `propagateTraceHeaderCorsUrls` only for other origins ([web-common utils-resource-timings.ts L474-L494](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/web-common/src/utils-resource-timings.ts#L474-L494)). This applies in both layouts:

- Dev: Vite proxies `/api`, so it is same origin.
- Prod: Hono serves the SPA, so it is same origin.

### 2.4 Browser OTLP export: direct to 4318 or proxied?

- otel-lgtm's collector enables CORS for `allowed_origins: [http://*]` on the HTTP receiver ([otelcol-config.yaml L6-L10](https://github.com/grafana/docker-otel-lgtm/blob/v0.41.2/docker/otelcol-config.yaml#L6-L10)). A browser on `http://localhost:5173` can therefore post to `http://localhost:4318` directly in dev.
- **Recommend a same-origin path `/otel/v1/traces` instead:**
  - In dev, a Vite `server.proxy` entry forwards to `http://localhost:4318` (rewrite `/otel` → ``).
  - In prod, a tiny Hono route forwards to `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`, with a body-size limit.
  - This avoids CORS. It works for an `https` production origin, which `http://*` does not cover. The browser never needs the collector's address.

---

## 3. `traceparent`: browser → Hono

### 3.1 With `HttpInstrumentation` (recommended)

- The incoming-request wrapper calls `propagation.extract(ROOT_CONTEXT, headers)` itself ([http.ts L595](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-http/src/http.ts#L595)). It runs the handler in that context. **No manual `propagation.extract` is needed.** **[tested]** The server span's parent was the sent `traceparent`.
- **The span ends on the response `close` event** ([http.ts L617-L627](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-http/src/http.ts#L617-L627)), so it covers the whole SSE stream. **[tested]** The server span ended after the Claude span and the last SSE event.
  - On client abort it also ends at `close`, with status from the 200 already sent (unset).
- **Span name.** It is a bare `POST` unless `http.route` is known. The route comes from `getRPCMetadata(context.active()).route` ([utils.ts](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-http/src/utils.ts)), and the span is renamed at finish ([http.ts L833-L836](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-http/src/http.ts#L833-L836)). This Hono middleware produced `POST /api/chat/:id` **[tested]**:

```ts
import { context } from '@opentelemetry/api';
import { getRPCMetadata, RPCType } from '@opentelemetry/core';
import { routePath } from 'hono/route';
app.use(async (c, next) => {
  await next();
  const md = getRPCMetadata(context.active());
  if (md?.type === RPCType.HTTP) md.route = routePath(c);
});
```

### 3.2 With `@hono/otel` (not recommended for SSE)

- It extracts too: `propagation.extract(otelContext.active(), c.req.header())` ([index.ts L117](https://github.com/honojs/middleware/blob/091f15c91d1fd2241c91a73fef42e4af5f3dd6b7/packages/otel/src/index.ts#L117)). It needs no ESM hook.
- **But it ends the span when `await next()` returns** ([index.ts L240-L253](https://github.com/honojs/middleware/blob/091f15c91d1fd2241c91a73fef42e4af5f3dd6b7/packages/otel/src/index.ts#L240-L253)).
  - Hono's `streamSSE` starts the callback with `run(stream, cb, onError)` **without awaiting it** and returns the `Response` at once ([sse.ts L73-L101](https://github.com/honojs/hono/blob/v4.13.23/src/helper/streaming/sse.ts#L73-L101)).
  - So the server span ends at response headers, before the stream runs. Child spans created inside the stream callback would hang off an ended span.
- By default it also records `url.full` with the full query string (README "getUrlFull").
- **Fallback if the ESM hook proves fragile:** use `@hono/otel` plus our own `stream_al_navegador` span that ends in `finally`/`stream.onAbort` ([stream.ts L87](https://github.com/honojs/hono/blob/v4.13.23/src/utils/stream.ts#L87)).

---

## 4. GenAI semantic conventions

### 4.1 Where they live, versions and stability

- **Moved.** `docs/gen-ai/*` in semantic-conventions v1.45.0 now reads "GenAI semantic conventions have moved to the OpenTelemetry GenAI semantic conventions repository" ([v1.45.0 docs/gen-ai/README.md](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/gen-ai/README.md)).
- **Current version:** `semantic-conventions-genai` **v0.1.0**, the "First standalone release". It lists changes since semconv v1.41.0 ([CHANGELOG](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/CHANGELOG.md)). Its README says "Schema URL: TODO".
- **Stability:** every GenAI document is `**Status**: Development` ([README](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/README.md), [client-inference.md](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/client-inference.md), [anthropic.md](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/anthropic.md)). This covers attributes, spans, metrics and events. Only borrowed core attributes (`error.type`, `server.address`, `server.port`) are Stable. Expect breaking renames; v0.1.0 alone has many.
- **`OTEL_SEMCONV_STABILITY_OPT_IN`:** the older docs defined `gen_ai_latest_experimental` ([v1.41.0 gen-ai-spans.md](https://github.com/open-telemetry/semantic-conventions/blob/v1.41.0/docs/gen-ai/gen-ai-spans.md)). v0.1.0 lists under Clarifications: "Remove the `OTEL_SEMCONV_STABILITY_OPT_IN` transition guidance for instrumentations using GenAI conventions v1.36.0 or earlier" (#198, [CHANGELOG L308](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/CHANGELOG.md#L308)). **Manual instrumentation doesn't need it.** We emit the v0.1.0 names directly.

### 4.2 Breaking renames vs the names in the ticket

All from the [v0.1.0 CHANGELOG](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/CHANGELOG.md):

| Ticket / older name | v0.1.0 |
|---|---|
| `gen_ai.client.token.usage` (histogram + `gen_ai.token.type`) | **Replaced** (#374) by `gen_ai.client.inference.operation.input_tokens` / `.output_tokens` histograms. Counters `gen_ai.client.inference.usage.*` were added. |
| `gen_ai.client.operation.duration` for inference | **"Inference operations are no longer reported on `gen_ai.client.operation.duration`; use `gen_ai.client.inference.duration`"** (#521) |
| `gen_ai.client.operation.time_to_first_chunk` | `gen_ai.client.inference.time_to_first_chunk` (#521) |
| `gen_ai.usage.cache_creation.input_tokens` | `gen_ai.usage.cache_write.input_tokens` (#440) |
| (none) | `gen_ai.prompt.name`, `gen_ai.prompt.version` added (#179, #696) |
| span type `gen_ai.inference.client` | `gen_ai.client.inference` |

### 4.3 The inference span (`gen_ai.client.inference`)

From [client-inference.md](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/client-inference.md) and its Anthropic refinement in [anthropic.md](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/anthropic.md):

- **Span name:** `{gen_ai.operation.name} {gen_ai.request.model}`, e.g. `chat claude-sonnet-5-5` ([L65](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/client-inference.md#L65)).
- **Span kind:** `CLIENT` (anthropic.md: "**Span kind** SHOULD be `CLIENT`").
- **Provider:** "`gen_ai.provider.name` MUST be set to `"anthropic"` and SHOULD be provided **at span creation time**" ([anthropic.md L24](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/anthropic.md#L24)). The old `gen_ai.system` is gone; `gen_ai.provider.name` replaces it.
- **Span duration covers retries:** "Clarify that a GenAI span SHOULD cover the duration of the operation as observed by the caller, including any retries" (#216, [CHANGELOG L319](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/CHANGELOG.md#L319)).
- **Status:** follow [Recording Errors](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/general/recording-errors.md).

Attributes we set (requirement level per anthropic.md):

| Attribute | Level | Our value |
|---|---|---|
| `gen_ai.operation.name` | Required | `chat` |
| `gen_ai.provider.name` | Required | `anthropic` |
| `gen_ai.request.model` | Cond. required | `claude-sonnet-5-5` / `claude-haiku-5-5` |
| `error.type` (Stable) | Cond. required (on error) | see §6 |
| `gen_ai.output.type` | Cond. required (if output format requested) | `json` for Recipe Cards (`output_config.format`) |
| `gen_ai.prompt.name` / `gen_ai.prompt.version` | Cond. required (named template / version available) | e.g. `recipe-cards` / `v3` |
| `gen_ai.request.stream` | Cond. required (iff streaming) | `true` |
| `gen_ai.conversation.id` | Cond. required ("iff readily available"). **No** UUID/trace-id fallback | the Adaptation chat id, if we have one |
| `server.address` / `server.port` | Recommended / cond. | `api.anthropic.com` / `443` |
| `gen_ai.request.max_tokens` | Recommended | from request |
| `gen_ai.request.reasoning.level` | Recommended | `output_config.effort` |
| `gen_ai.response.id`, `gen_ai.response.model` | Recommended | from `message_start` |
| `gen_ai.response.finish_reasons` | Recommended (string[]) | `[stop_reason]`, e.g. `["end_turn"]` |
| `gen_ai.response.time_to_first_chunk` | Recommended if streaming (s) | §5.2 |
| `gen_ai.usage.input_tokens` | Recommended | **`input_tokens + cache_read_input_tokens + cache_creation_input_tokens`** |
| `gen_ai.usage.output_tokens` | Recommended | `output_tokens` |
| `gen_ai.usage.cache_read.input_tokens` | Recommended when non-zero | `cache_read_input_tokens` |
| `gen_ai.usage.cache_write.input_tokens` | Recommended when non-zero | `cache_creation_input_tokens` |
| `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`, `gen_ai.tool.definitions` | **Opt-In** | never by default (§8) |

- **Anthropic token rule:** "Anthropic `input_tokens` excludes cached tokens. Compute: `gen_ai.usage.input_tokens = input_tokens + cache_read_input_tokens + cache_write_input_tokens`" ([anthropic.md L199-L200](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/anthropic.md#L199-L200)). **[tested]** The SDK's built-in span reported `input_tokens: 15` for a fake response with 10 input + 5 cache-read tokens.
- **finish_reasons note [18]** (verbatim, [client-inference.md L208](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/client-inference.md#L208)):
  > For interrupted generations, instrumentations SHOULD report the provider-reported interruption reason when available and `interrupted` otherwise.
  >
  > Each position SHOULD contain the finish reason for the corresponding choice/candidate. If a finish reason was expected but not received, for example because generation failed, was cancelled, or a stream ended before the final event, instrumentations SHOULD report `error` for that position instead of omitting it.
  >
  > `error` indicates that the generation ended abnormally, whether reported by the provider or inferred by the instrumentation.
- **Anthropic values.** No mapping from Anthropic's `stop_reason` values to OTel values is defined in anthropic.md. It says the conventions "extend and override" the generic ones and lists no mapping. Recording the raw `stop_reason` (`end_turn`, `max_tokens`, `refusal`, `tool_use`, …) follows the "provider-reported" wording **[interpretation]**.

### 4.4 Official/contrib Anthropic instrumentation vs manual spans

- **`@opentelemetry/instrumentation-anthropic` 0.2.0** (contrib) supports `@anthropic-ai/sdk` "`>=0.65.0 <0.134.0`". It says "`@anthropic-ai/sdk` 0.134.0 and later trace their own API calls with the GenAI semantic conventions whenever a tracer provider is registered, so this instrumentation does not patch those versions" ([README](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/fc3b13eb41e9512fb0d769b431583f90b5ef8326/packages/instrumentation-anthropic/README.md)). **It does nothing for 1.16.0.**
- **The SDK's built-in tracing** was added in 0.134.0: "If your app registers a global tracer provider, the SDK will create spans with it after upgrading … To disable, pass `openTelemetry: false` to the client or set `ANTHROPIC_OPEN_TELEMETRY=false`" ([CHANGELOG L542-L544](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/CHANGELOG.md#L542-L544)). What 1.16.0 does ([internal/tracing.ts](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts)):
  - **One CLIENT "call span" per SDK method call, covering all retries.** "This SDK emits no span per attempt. The application's HTTP instrumentation, when it has one, emits each 'attempt span' as a child of the call span" ([L9-L13](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts#L9-L13)). Retries show only as `http.request.resend_count`.
  - The span name is `anthropic.messages.create`, not `chat {model}` ([L430](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts#L430)). It sets `gen_ai.provider.name`, `operation.name`, `request.model`, `max_tokens`, `reasoning.level`, `request.stream`, `response.id/model`, usage incl. cache, `time_to_first_chunk` and `anthropic.request.id`.
  - It records **`anthropic.message.stop_reason`, not `gen_ai.response.finish_reasons`**. A grep for `finish_reason` in `src/` returns nothing.
  - **Abort leaves status unset and records no reason.** `setErrorStatus` returns early for `APIUserAbortError` ([L923-L930](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts#L923-L930)). Errors get `error.type` = the API error envelope type (e.g. `rate_limit_error`), `client_timeout_error`, `connection_error` or the status code ([L944-L963](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts#L944-L963)).
  - Content is off by default (`contentMode` default `'metadata_only'`). It is switched on by `ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE=content`, **not** by the standard `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` ([L105-L118](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts#L105-L118), [L197-L215](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts#L197-L215)).
  - It injects `traceparent` (and `baggage` if the propagator writes it) into each attempt unless `propagation: false`.
  - It emits **no metrics**: there is no `getMeter` in `src/`.
  - The app gets **no handle to the span**, so it cannot add prompt version, attempt or cost.
  - **[tested]** The call span is the active span during `fetch` ([client.ts L1648](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L1648)), so an undici span nests under it. The call span itself nests under the active server span.
  - **[tested]** With `openTelemetry: false`, no SDK span is created. No SDK `traceparent` is injected either, because injection requires a span ([client.ts L1685](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/client.ts#L1685)).
- **Recommendation: `new Anthropic({ maxRetries: 0, openTelemetry: false })` plus manual GenAI spans and metrics in the AI Client.**
  - We need app-computed usage, time to first token, `error.type`, cancel reasons and cost for metrics anyway (§5).
  - The built-in span can't carry our attributes or reasons.
  - Leaving it on would duplicate `gen_ai.usage.*` across two spans.
  - Set the option **explicitly in code**. Otherwise the SDK traces as soon as `NodeSDK` registers a provider.

### 4.5 "One span per attempt" given the SDK's internal retries

- With the SDK's default `maxRetries: 2`, attempts are invisible except as `http.request.resend_count` on its call span, or as undici child spans if that instrumentation is on.
- The SDK does **not** retry mid-stream SSE `error` events (see `research/claude-ts-sdk.md`).
- The brief asks for "Cada intento de llamada a Claude es un span propio", and semconv #216 says the GenAI span covers the whole operation including retries. Both hold with:
  - **`maxRetries: 0`** and our own retry loop (429/529/5xx, backoff with jitter, honour `retry-after`).
  - **One `chat {model}` CLIENT span** per logical inference. It covers all attempts and backoff, and carries `gen_ai.*`.
  - **One child INTERNAL span per attempt**, `claude.attempt`. It carries `quecomemos.attempt`, `http.response.status_code`, `error.type`, `quecomemos.retry.delay` and `anthropic.request.id`. If `UndiciInstrumentation` is enabled, the HTTP span nests under it.
- **A schema-repair retry is a new logical inference**, because the input changes: "reintento indicando el error". It gets its own `chat` span under the same parent, with `quecomemos.repair=true`.
- This deviates from the brief's flat drawing (attempts as siblings), but each attempt is still its own span. I chose this over putting `gen_ai.*` on each attempt because #216 is explicit, and token counters are recorded per attempt anyway (§5).

### 4.6 Constants

- `@opentelemetry/semantic-conventions@1.45.0/incubating` still exports the **pre-v0.1.0** GenAI names: `METRIC_GEN_AI_CLIENT_TOKEN_USAGE`, `METRIC_GEN_AI_CLIENT_OPERATION_DURATION`, `METRIC_GEN_AI_CLIENT_OPERATION_TIME_TO_FIRST_CHUNK`, `ATTR_GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS`, `ATTR_GEN_AI_TOKEN_TYPE`. It exports **no** `ATTR_GEN_AI_PROMPT_VERSION` and no `gen_ai.client.inference.*` metric constants **[tested: grep of the installed `.d.mts`]**.
- **Use local string constants** for GenAI names, as the Anthropic SDK does ("They are copied rather than imported", [tracing.ts L46-L49](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts#L46-L49)).
- Use the stable root export only for `ATTR_ERROR_TYPE`, `ATTR_SERVER_ADDRESS` and similar.

---

## 5. Custom attributes and the metrics table

### 5.1 Naming custom attributes

- [naming.md "Recommendations for application developers"](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/general/naming.md#L172-L198) says to prefix app-internal names "by your application name". It also says: "It is not recommended to use existing OpenTelemetry semantic convention namespace as a prefix for a new company- or application-specific attribute name."
- **`app.*` is an existing semconv namespace.** It holds `app.build_id`, `app.installation.id`, `app.screen.name`, … ([registry/attributes/app.md](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/registry/attributes/app.md)). So **don't** use `app.prompt.version` etc. Use the prefix **`quecomemos.`**.
- **Prompt version is already a GenAI attribute.** Use `gen_ai.prompt.name` + `gen_ai.prompt.version`. These also satisfy the evals line "etiquetada con la versión del prompt y el modelo, también en las trazas".

| Brief asks for | Attribute | Span |
|---|---|---|
| versión del prompt | `gen_ai.prompt.name`, `gen_ai.prompt.version` (semconv) | `chat …` |
| número de intento | `quecomemos.attempt` (int, 1-based) | `claude.attempt` (and the count on `chat …`) |
| coste estimado | `quecomemos.cost.estimated` (double, USD) | `chat …` (sum over attempts) and `claude.attempt` |
| motivo de cancelación | `quecomemos.cancel.reason` (`user_stop` / `client_disconnect` / `timeout`) | `chat …`, the server request span, the `ui.*` span |
| retry wait | `quecomemos.retry.delay` (s) | `claude.attempt` |
| stream phase of an error | `quecomemos.stream.phase` (`before_first_chunk` / `mid_stream`) | `chat …` |

- **Cost.** Per attempt, `(input × p_in + cache_read × p_cache_read + cache_write × p_cache_write + output × p_out) / 1e6`, from model prices in config.
  - Prices are out of scope here; see the pricing research.
  - Use the raw Anthropic fields, not `gen_ai.usage.input_tokens`, which already includes the cache tokens.
  - Count failed and partial attempts that reported usage, since they are billed.

### 5.2 The brief's metrics as OTel instruments

- Recorded in the AI Client and the route handlers, from a single `Meter` (`metrics.getMeter('quecomemos')`).
- Histograms use the semconv advisory buckets `[0.01, 0.02, 0.04, … 81.92]` s ([client-inference.md L513](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/client-inference.md#L513)), passed as `advice.explicitBucketBoundaries`.
- Common GenAI attrs = `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model` (+ `gen_ai.response.model`, `server.address`).
- **No content, no allergen names, no user ids** on any metric attribute.

| Brief metric | Instrument | Name | Unit | Attributes | Recorded when |
|---|---|---|---|---|---|
| Duración de las llamadas a Claude | Histogram | `gen_ai.client.inference.duration` (semconv) | `s` | common + `error.type` on failure | `chat …` span end (logical op, incl. retries). Cancelled ops: record without `error.type`, or skip **[decide]** |
| Tiempo hasta el primer token | Histogram | `gen_ai.client.inference.time_to_first_chunk` (semconv) | `s` | common | First non-empty `content_block_delta`, measured from the logical op start (incl. failed attempts and backoff, note [19]). Streaming only. Never if no chunk |
| Tokens consumidos (entrada y salida) | Counter ×2 (+2 optional) | `gen_ai.client.inference.usage.input_tokens`, `…usage.output_tokens` (+ `…usage.cache_read.input_tokens`, `…usage.cache_write.input_tokens`) (semconv) | `{token}` | common + **`gen_ai.token.modality="text"` (Required)** | Each attempt end, "Record only known, positive counts, including from failed operations" ([CHANGELOG](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/CHANGELOG.md)). Use the last `message_start`/`message_delta` usage seen, since `finalMessage()` rejects after abort |
| Coste estimado | Counter (double) | `quecomemos.gen_ai.cost` | `{USD}` | common | Each attempt end with usage. "Por día" = `increase(...[1d])` in Prometheus |
| Errores por tipo (429, 5xx, timeout…) | Counter | `quecomemos.gen_ai.attempt.errors` | `{error}` | common + `error.type` + `quecomemos.stream.phase` | Each **attempt** that fails (cancellation excluded). An op-level histogram only keeps the final `error.type`, so "429 then ok" would otherwise vanish |
| Reintentos | Counter | `quecomemos.gen_ai.retries` | `{retry}` | common + `error.type` of the triggering failure | Each time the loop schedules another attempt |
| Respuestas que no cumplen el esquema | Counter | `quecomemos.recipe.schema_failures` | `{response}` | `gen_ai.request.model`, `gen_ai.prompt.name`, `gen_ai.prompt.version`, `quecomemos.repair` | Zod validation fails on a Recipe Card or `update_recipe` input |
| Cancelaciones | Counter | `quecomemos.gen_ai.cancellations` | `{cancellation}` | common + `quecomemos.cancel.reason` + `quecomemos.stream.phase` | Abort reaches the AI Client |
| Recetas descartadas por alergias | Counter | `quecomemos.recipe.allergen_rejections` | `{recipe}` | `gen_ai.request.model`, `gen_ai.prompt.version` (**no allergen attribute**: health data) | The code allergen check drops or flags a recipe |

- Free extra: `http.server.request.duration` from `HttpInstrumentation` ([README "Metrics"](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-http/README.md)).
- Optional semconv histograms `gen_ai.client.inference.operation.input_tokens` / `.output_tokens` (`{token}`, buckets `[1, 4, 16, … 67108864]`) give per-call distributions ([gen-ai-token-metrics.md](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/gen-ai-token-metrics.md)). They are not needed for the brief.
- **Dev export interval.** `OTEL_METRIC_EXPORT_INTERVAL` defaults to 60 s ([sdk-node README](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-sdk-node/README.md)). Set `5000` in dev so metrics appear right after the one-command start.

---

## 6. Cancellation and mid-stream errors on spans

- **Errors** ([recording-errors.md L42-L58](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/general/recording-errors.md#L42-L58)):
  - Status MUST stay unset on success.
  - On error: "SHOULD set the span status code to `Error`" and "SHOULD set the `error.type` attribute".
  - The status description "SHOULD be set to the exception message" — but only when it is "not expected to contain sensitive details".
- **Exceptions:** "instrumentation SHOULD record this exception as a log record" ([L84-L94](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/general/recording-errors.md#L84-L94)). Exceptions-on-spans conventions are **Deprecated** ([exceptions/README.md](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/exceptions/README.md)), and the 3.x migration guide notes "span events are deprecated". `span.recordException` still exists in API 1.10.
  - **Prefer one pino `error` log in the span's context** (it gets `trace_id`/`span_id`) over `recordException`.
  - Do not record the same exception twice.
- **Cancellation is not an error.**
  - HTTP semconv: "If the HTTP client instrumentation can detect that the request was cancelled intentionally by the caller (e.g., via context cancellation or an abort signal), the cancellation SHOULD NOT be treated as an error: the span status SHOULD be left unset and `error.type` SHOULD NOT be set" ([http-spans.md L115-L118](https://github.com/open-telemetry/semantic-conventions/blob/v1.45.0/docs/http/http-spans.md#L115-L118)).
  - The Anthropic SDK does the same for `APIUserAbortError` (§4.4).
  - The brief wants the reason, so set `quecomemos.cancel.reason` and per note [18] `gen_ai.response.finish_reasons: ["error"]`. The "cancelled" wording in [18] maps to `error`, while `interrupted` is for provider-side interruptions **[interpretation, see quote §4.3]**.
- **`error.type` values (low cardinality).** Reuse the SDK's own mapping ([tracing.ts L944-L963](https://github.com/anthropics/anthropic-sdk-typescript/blob/a99a9446e88658e2e5524e6719875ee1498412c1/src/internal/tracing.ts#L944-L963)) so values match the SDK's vocabulary:
  - `APIError.type` from the error envelope: `rate_limit_error`, `overloaded_error`, `api_error`, `invalid_request_error`, `authentication_error`, …
  - `client_timeout_error` for `APIConnectionTimeoutError`.
  - `connection_error` for `APIConnectionError`.
  - Otherwise the status code as a string.
  - A mid-stream SSE `error` event carries the same `type` and is tagged `quecomemos.stream.phase="mid_stream"`.
- **Ending spans correctly when the SSE stream is aborted.**
  - Browser abort → server `c.req.raw.signal` → SDK `{ signal }`. The SDK throws `APIUserAbortError` from the iterator **[tested: "handler caught APIUserAbortError"]**.
  - End `claude.attempt` and `chat …` in a `finally` with the cancel attributes. End `stream_al_navegador` in `finally` or Hono's `stream.onAbort`.
  - The `HttpInstrumentation` server span ends by itself on `close`, with status unset **[tested]**.
  - The browser fetch span ends via the rejected clone read with status 0 and no error (§2.2).
- **Status description.** The status description and any recorded exception message are telemetry. API error messages and Zod issue text may echo input. Use `error.type` and a fixed description, not `err.message`, unless sanitized. Zod v4 issue-message content was not checked **[unverified]**.
  - Note: `HttpInstrumentation`'s `setSpanWithError` copies `error.message` into the status and calls `recordException` ([utils.ts L185-L190](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-http/src/utils.ts#L185-L190)), but only for socket/response errors.

---

## 7. Logs

| Option | Correlation (`trace_id`/`span_id` in JSON) | Logs to Loki via OTLP | Needs ESM hook | Notes |
|---|---|---|---|---|
| **pino + `@opentelemetry/instrumentation-pino` 0.71.0** | Yes: adds `trace_id`, `span_id`, `trace_flags` | Yes: "log sending" adds a destination that feeds the OTel Logs SDK | Yes | Supports pino `>=5.14.0 <11` (pino latest is 10.4.0). Toggle with `disableLogSending`/`disableLogCorrelation` ([README](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/fc3b13eb41e9512fb0d769b431583f90b5ef8326/packages/instrumentation-pino/README.md)) |
| pino + a `mixin()` reading `trace.getActiveSpan()?.spanContext()` | Yes | No (stdout only) | No | Fallback if the hook or bundling is a problem |
| OTel Logs API (`logs` from `@opentelemetry/api`) directly | Automatic in the SDK | Yes | No | Stable in 3.x ("OTel JS has stabilized the Logs signal!", [migration guide L106](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/doc/3.x/migration-guide.md#L106)). It gives no stdout JSON, so you need a logger anyway |

**Recommendation: pino 10 + `PinoInstrumentation`** (correlation + sending), with `logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })]` in `NodeSDK`.

- We already need the ESM hook for `HttpInstrumentation`.
- stdout keeps JSON lines with `trace_id`/`span_id` (the brief's requirement), and Loki gets the same records over OTLP, linked to Tempo.
- Add pino `redact` for `req.headers.authorization`, `x-api-key` and any body field. Never log Ingredient Lists, chat text or the Allergy Profile.
- **[unverified]** `PinoInstrumentation` under the `module.register` hook with pino as an external dependency was not run in the scratch test.

---

## 8. Content and PII: keeping user content and health data out

- **GenAI content capture** ([gen-ai-spans.md "Content capture configuration" L529-L572](https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/gen-ai/gen-ai-spans.md#L529-L572)):
  - Content capture "is gated by an explicit user opt-in".
  - The env var "MUST be named `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`", with values `NO_CONTENT` (**default**), `SPAN_ONLY`, `EVENT_ONLY` and `SPAN_AND_EVENT`.
  - Invalid values SHOULD fall back to `NO_CONTENT`.
  - It governs `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`, `gen_ai.tool.call.arguments`/`.result` and `gen_ai.prompt.variables`.
  - It does **not** govern `gen_ai.tool.definitions`, which is still Opt-In and "may contain sensitive information".
- **Our manual spans implement the same switch.** Honour `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`, and **refuse it when `NODE_ENV=production`** (brief: "nunca en producción").
- **The Allergy Profile is inside the system prompt** (as a restriction), so `gen_ai.system_instructions` is health data even in debug mode. Capture it only with an extra explicit flag, or redact the allergy block.
- **Anthropic SDK:** `openTelemetry: false` (§4.4) also removes `ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE=content` as a leak path. If the SDK span is ever re-enabled, the production guard must force `contentMode: 'metadata_only'` in code, because the SDK ignores the standard env var.
- **http/fetch instrumentations:**
  - No headers by default: `headersToSpanAttributes` is opt-in in http, undici and `@hono/otel` ("By default, no headers are captured").
  - No bodies: http only records body *size* via opt-in headers. Fetch's `measureRequestSize` is off by default and records size only.
  - **URLs:** server spans record `url.path` and `url.query`, and client spans `url.full`. Only signature-style params are redacted by default ([http README "Query parameter redaction"](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-http/README.md)).
  - Our API is `POST` with JSON bodies, so **never put Ingredient Lists, chat text or allergy flags in query strings or path params**.
  - The browser fetch span records `url.full`.
- **Propagation:** use only `W3CTraceContextPropagator`, not the default composite with `W3CBaggagePropagator`, so no `baggage` header goes to api.anthropic.com or the browser. Never put user data in baggage.
- **Errors:** see §6. Don't put exception messages or Zod issue text into span status or `recordException` without sanitizing.
- **Metrics:** no allergen, ingredient or free-text attribute values (high cardinality + PII).
- **Logs:** pino `redact`. Never log request bodies. Never log the API key (the brief requires both).

**Default-off checklist**

- [ ] `new Anthropic({ maxRetries: 0, openTelemetry: false })`. If ever `true`, use `traces: { contentMode: 'metadata_only' }` in code.
- [ ] Manual GenAI spans read `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`, default `NO_CONTENT`, forced to `NO_CONTENT` in production.
- [ ] `gen_ai.system_instructions` never carries the Allergy Profile, even when capture is on.
- [ ] Propagator = `W3CTraceContextPropagator` only (server and browser).
- [ ] No `headersToSpanAttributes` and no `measureRequestSize`.
- [ ] No user content in URLs. `POST` bodies only.
- [ ] Span status descriptions use fixed strings and `error.type`, not raw messages.
- [ ] pino `redact` for auth headers, and no body logging.
- [ ] Metric attributes come from a fixed allowlist.
- [ ] A test asserts that exported spans and logs from a recipe and a chat request contain none of the Ingredient List, chat text or allergy strings, using `InMemorySpanExporter` from `@opentelemetry/sdk-trace`.

---

## 9. otel-lgtm

- **Image:** `grafana/otel-lgtm:0.41.2` (Docker Hub tag pushed 2026-11-27; repo tag [v0.41.2](https://github.com/grafana/docker-otel-lgtm/tree/v0.41.2)). Pin it rather than use `latest`.
- **Ports** (Dockerfile `EXPOSE`): 3000 Grafana, 4317 OTLP gRPC, 4318 OTLP HTTP, 3200 Tempo, 9090 Prometheus, 4040 Pyroscope ([Dockerfile L180-L193](https://github.com/grafana/docker-otel-lgtm/blob/v0.41.2/docker/Dockerfile#L180-L193)).
- **Pipelines:** the collector routes traces → Tempo, metrics → Prometheus (`/api/v1/otlp`) and logs → Loki (`/otlp`) ([otelcol-config.yaml](https://github.com/grafana/docker-otel-lgtm/blob/v0.41.2/docker/otelcol-config.yaml)).
- **Pointing the exporters at it:** `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` (`http/protobuf` default). The SDK appends `/v1/traces`, `/v1/metrics` and `/v1/logs` per the OTLP exporter spec **[unverified: spec page not re-read]**.
- **Browser OTLP:** the HTTP receiver has `cors.allowed_origins: ["http://*"]` ([L6-L10](https://github.com/grafana/docker-otel-lgtm/blob/v0.41.2/docker/otelcol-config.yaml#L6-L10)), so the browser can post directly in dev. The proxy is still recommended (§2.4).
- **Prometheus names.** OTLP metric names (`gen_ai.client.inference.duration`) appear in Prometheus translated, e.g. dots → underscores plus unit and `_total` suffixes. Check the names in Grafana before writing the dashboard **[unverified]**.
- **Dashboards:** custom dashboards are provisioned by mounting JSON + a provisioning YAML ([README "Add custom dashboards"](https://github.com/grafana/docker-otel-lgtm/blob/v0.41.2/README.md)). This covers the brief's optional Grafana panel.

```yaml
# docker-compose.yml (excerpt)
services:
  lgtm:
    image: grafana/otel-lgtm:0.41.2
    ports: ["3000:3000", "4317:4317", "4318:4318"]
```

---

## Recommendation

### Packages

- **Server:**
  - `@opentelemetry/api@1.10`, `@opentelemetry/sdk-node@0.302`, `@opentelemetry/sdk-trace@3.1`, `@opentelemetry/sdk-metrics@3.1`, `@opentelemetry/sdk-logs@3.1`, `@opentelemetry/resources@3.1`, `@opentelemetry/core@3.1`.
  - `@opentelemetry/exporter-{trace,metrics,logs}-otlp-proto@0.302`, `@opentelemetry/instrumentation@0.302`, `@opentelemetry/instrumentation-http@0.301`, `@opentelemetry/instrumentation-pino@0.71`, `@opentelemetry/semantic-conventions@1.45`, `pino@10`.
  - Optional: `@opentelemetry/instrumentation-undici@0.35`.
- **Browser:** `@opentelemetry/api`, `@opentelemetry/sdk-trace`, `@opentelemetry/core`, `@opentelemetry/resources`, `@opentelemetry/exporter-trace-otlp-http@0.302`, `@opentelemetry/instrumentation-fetch@0.302`, `@opentelemetry/instrumentation`.
- **Not used:** `auto-instrumentations-node`, `@hono/otel`, `@opentelemetry/instrumentation-anthropic`, Traceloop, and the removed `sdk-trace-*`/`api-logs` packages.

### Files

- `src/server/otel-register.mjs`: `module.register('@opentelemetry/instrumentation/hook.mjs', import.meta.url)`.
- `src/server/telemetry.ts`: `NodeSDK` with:
  - resource `service.name=quecomemos-api`
  - `textMapPropagator: new W3CTraceContextPropagator()`
  - `spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })]`
  - `metricReaders: [new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter() })]`
  - `logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })]`
  - `instrumentations: [new HttpInstrumentation({ ignoreIncomingRequestHook: r => r.url?.startsWith('/otel/') ?? false }), new PinoInstrumentation()]`
  - `process.on('SIGTERM', () => sdk.shutdown())`
  - All endpoints come from `OTEL_EXPORTER_OTLP_ENDPOINT`.
- `src/server/telemetry/genai.ts`: local GenAI constants, `withInferenceSpan()`, `withAttemptSpan()`, the instruments from §5.2, the cost function, and the content-capture guard.
- `src/server/telemetry/route-name.ts`: the `getRPCMetadata` Hono middleware (§3.1).
- `src/server/telemetry/otlp-proxy.ts`: `POST /otel/v1/traces` → collector, with a body limit (prod).
- `src/client/telemetry.ts`: §2.1. `vite.config.ts` gets a `/otel` proxy → `http://localhost:4318`.
- `docker-compose.yml`: `grafana/otel-lgtm:0.41.2`. `.env.example` gets `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`, `OTEL_SERVICE_NAME=quecomemos-api`, `OTEL_METRIC_EXPORT_INTERVAL=5000` and `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT=NO_CONTENT`.

### Span tree: one Recipe Card request with a 429 retry

```
ui.recipes.generate                       (browser, INTERNAL; ends when the SSE reader ends/aborts; quecomemos.cancel.reason on abort)
└─ POST                                   (browser fetch CLIENT; injects traceparent; ends when the clone body is fully read)
   └─ POST /api/recipes                   (server SERVER, HttpInstrumentation; ends on response 'close')
      ├─ validar_entrada                  (INTERNAL)
      ├─ chat claude-sonnet-5-5           (CLIENT; gen_ai.operation.name=chat, gen_ai.provider.name=anthropic,
      │  │                                  gen_ai.request.model, gen_ai.output.type=json, gen_ai.prompt.name/version,
      │  │                                  gen_ai.request.stream, gen_ai.response.model/id, gen_ai.response.finish_reasons,
      │  │                                  gen_ai.usage.*, gen_ai.response.time_to_first_chunk, quecomemos.cost.estimated)
      │  ├─ claude.attempt                (quecomemos.attempt=1, http.response.status_code=429,
      │  │                                  error.type=rate_limit_error, status=Error, quecomemos.retry.delay=…)
      │  └─ claude.attempt                (quecomemos.attempt=2, status unset, anthropic.request.id=…)
      ├─ validar_esquema                  (INTERNAL; on failure → second `chat …` span with quecomemos.repair=true)
      ├─ comprobar_alergenos              (INTERNAL; quecomemos.recipes.rejected=<count>, no allergen names)
      └─ stream_al_navegador              (INTERNAL; ends in finally / stream.onAbort)
```

- For the Adaptation chat (Haiku 5.5, streamed tool call), the `chat claude-haiku-5-5` span overlaps `stream_al_navegador`, because text is forwarded as it arrives.
- On "Detener":
  - The attempt and `chat` spans end with status unset, `quecomemos.cancel.reason=user_stop` and `gen_ai.response.finish_reasons=["error"]`.
  - `quecomemos.gen_ai.cancellations` is incremented.
  - The usage seen so far still goes to the token and cost counters.

### Instruments

- `gen_ai.client.inference.duration`
- `gen_ai.client.inference.time_to_first_chunk`
- `gen_ai.client.inference.usage.input_tokens`
- `gen_ai.client.inference.usage.output_tokens`
- `gen_ai.client.inference.usage.cache_read.input_tokens`
- `gen_ai.client.inference.usage.cache_write.input_tokens`
- `quecomemos.gen_ai.cost`
- `quecomemos.gen_ai.attempt.errors`
- `quecomemos.gen_ai.retries`
- `quecomemos.gen_ai.cancellations`
- `quecomemos.recipe.schema_failures`
- `quecomemos.recipe.allergen_rejections`
- (free) `http.server.request.duration`

See §5.2 for type, unit, attributes and where each is recorded.

## Open questions / unverified

- **OTel JS release in flight.** 3.1.2 / 0.302.0 was being published on 2026-12-02. `@opentelemetry/instrumentation-http` was still 0.301.2 and git tags were missing. Re-run `npm view` before pinning in `package.json`. The scratch test used 3.1.1 / 0.301.2.
- **GenAI semconv is Development and moved repos (v0.1.0).** Names may change again. Consumers should pin to v0.1.0 in code comments.
- **`stop_reason` → `finish_reasons`.** Raw Anthropic values vs a mapping, and `["error"]` vs `["interrupted"]` on user cancel, are an interpretation of note [18]. Anthropic.md defines no mapping.
- **Cancelled operations on `gen_ai.client.inference.duration`.** Recording without `error.type` would mix them with successes. Skipping them loses latency data. This is a choice for us to make.
- **`tsx watch --import …`** and the prod `node --import …` with tsup output are not tested. Only `tsx --import` was.
- **tsup externalizes `dependencies` by default**, which keeps pino patchable. Not checked against tsup docs.
- **`PinoInstrumentation` under the `module.register` hook** was not run.
- **Browser:** the `StackContextManager` parenting of the fetch span under a `ui.*` span was not tried in a browser. The relative-vs-absolute OTLP URL in the browser exporter, and its `fetch`/`sendBeacon` transport, were not read.
- **otel-lgtm Prometheus name translation** of dotted OTLP metric names was not checked.
- **OTLP exporter path appending** (`/v1/traces` etc. from `OTEL_EXPORTER_OTLP_ENDPOINT`) is from memory of the OTLP exporter spec, not re-read here.
- **Zod v4 issue messages** may include input values. Not checked.
- **Traceloop `@traceloop/instrumentation-anthropic`** support for `@anthropic-ai/sdk` 1.16 was not checked. It is excluded anyway because it is on the 2.x OTel line.
- **The `@anthropic-ai/sdk` OTel docs page** (`platform.claude.com/docs/en/manage-claude/opentelemetry/sdk`, linked from the CHANGELOG) was not read. The findings come from source.
