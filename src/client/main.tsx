import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApi } from "./api";
import { App } from "./App";
import { initTelemetry } from "./telemetry";
import "./styles.css";

// Before the first server call, so the health check is traced. Tests render
// the App through test/support/render-app and never trace.
if (import.meta.env.MODE !== "test") initTelemetry();

const root = document.getElementById("root");
if (root === null) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <App api={createApi()} />
  </StrictMode>,
);
