// The provisioned Grafana dashboard must query only metrics the app emits: the
// Prometheus names are derived from the instrument names in `src/`, so a
// renamed instrument fails here instead of leaving an empty panel.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");

interface Instrument {
  kind: "Counter" | "Histogram";
  name: string;
  unit: string | undefined;
}

/** Every `meter.createCounter` / `createHistogram` call in the app's source. */
function appInstruments(): Instrument[] {
  const files = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" }).filter(
    (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file),
  );
  // The options object runs to the `})` that closes the call: units like `{token}` hold braces.
  const pattern = /create(Counter|Histogram)\(\s*"([^"]+)"\s*,\s*\{([\s\S]*?)\}\s*,?\s*\)/g;
  return files.flatMap((file) =>
    [...readFileSync(join(root, "src", file), "utf8").matchAll(pattern)].map((m) => ({
      kind: m[1] as Instrument["kind"],
      name: m[2] ?? "",
      unit: /unit:\s*"([^"]*)"/.exec(m[3] ?? "")?.[1],
    })),
  );
}

// Prometheus's OTLP translation (UnderscoreEscapingWithSuffixes, the default in
// otel-lgtm): dots become underscores, a unit suffix is added unless the unit is
// a `{annotation}`, counters get `_total`, histograms their three series.
const UNIT_SUFFIX: Record<string, string> = { s: "seconds", ms: "milliseconds", By: "bytes" };

function prometheusNames({ kind, name, unit }: Instrument): string[] {
  let base = name.replaceAll(".", "_");
  const suffix = unit === undefined || unit.startsWith("{") ? undefined : UNIT_SUFFIX[unit];
  if (suffix !== undefined && !base.endsWith(`_${suffix}`)) base = `${base}_${suffix}`;
  return kind === "Counter"
    ? [`${base}_total`]
    : [`${base}_bucket`, `${base}_sum`, `${base}_count`];
}

interface Dashboard {
  title: string;
  panels: { title: string; targets?: { expr: string }[] }[];
}

const dashboard = JSON.parse(
  readFileSync(join(root, "grafana", "dashboards", "quecomemos.json"), "utf8"),
) as Dashboard;

describe("the Grafana dashboard", () => {
  const instruments = appInstruments();
  const emitted = new Set(instruments.flatMap(prometheusNames));

  it("derives the metric names from the app's instruments", () => {
    // Guards the scan itself: a broken pattern would let every query pass.
    expect(instruments.length).toBeGreaterThanOrEqual(15);
    expect(emitted).toContain("gen_ai_client_inference_duration_seconds_bucket");
    expect(emitted).toContain("gen_ai_client_inference_usage_input_tokens_total");
    expect(emitted).toContain("quecomemos_recipe_allergen_rejections_total");
  });

  it("has a panel for each row of the brief's metrics table", () => {
    expect(dashboard.panels.map((panel) => panel.title)).toEqual([
      "Duración de las llamadas a Claude (p50/p95)",
      "Tiempo hasta el primer token (p50/p95)",
      "Tokens de entrada y salida",
      "Coste estimado por día y modelo (USD)",
      "Errores por tipo",
      "Reintentos",
      "Fallos de esquema",
      "Cancelaciones",
      "Recetas descartadas",
    ]);
  });

  it("queries only metrics the app emits", () => {
    for (const panel of dashboard.panels) {
      const exprs = (panel.targets ?? []).map((target) => target.expr);
      expect(exprs, panel.title).not.toEqual([]);
      for (const expr of exprs) {
        // A metric is a selector: its name is followed by `[` or `{`; label names aren't.
        const names = [...expr.matchAll(/\b(?:gen_ai|quecomemos)_\w+(?=[[{])/g)].map((m) => m[0]);
        expect(names, `${panel.title}: ${expr}`).not.toEqual([]);
        expect(
          names.filter((name) => !emitted.has(name)),
          `${panel.title}: ${expr}`,
        ).toEqual([]);
      }
    }
  });

  it("counts only Allergen discards as discarded recipes", () => {
    const panel = dashboard.panels.find((p) => p.title === "Recetas descartadas");
    const metrics = (panel?.targets ?? []).flatMap((target) =>
      [...target.expr.matchAll(/\bquecomemos_\w+(?=[[{])/g)].map((m) => m[0]),
    );
    expect(metrics.sort()).toEqual([
      "quecomemos_adaptation_allergen_rejections_total",
      "quecomemos_recipe_allergen_rejections_total",
    ]);
  });
});
