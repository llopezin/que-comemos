import { useEffect, useRef, useState } from "react";
import type { Api, HealthStatus } from "./api";

export interface AppProps {
  api: Api;
}

/** The "Mesa de trabajo": header, sidebar (Ingredient List, Allergy Profile) and main area. */
export function App({ api }: AppProps) {
  const serverHealth = useServerHealth(api);

  return (
    <div className="mesa">
      <header className="mesa-header">
        <h1>¿Qué cocino con esto?</h1>
        {/* The Allergy Profile chip lands here. */}
        <div className="mesa-profile-chip" />
      </header>
      <aside className="mesa-sidebar">
        <section aria-labelledby="ingredient-list-heading">
          <h2 id="ingredient-list-heading">Lo que tienes</h2>
        </section>
        <section aria-labelledby="allergy-profile-heading">
          <h2 id="allergy-profile-heading">Alergias e intolerancias</h2>
        </section>
      </aside>
      <main className="mesa-main">
        {serverHealth === "unreachable" && (
          <p role="alert" className="server-unreachable">
            No podemos conectar con el servidor. Prueba a recargar la página.
          </p>
        )}
      </main>
    </div>
  );
}

/**
 * Checks the server once on load. The promise is kept in a ref so StrictMode's
 * second effect run reuses it instead of sending another request.
 */
function useServerHealth(api: Api): HealthStatus | "checking" {
  const check = useRef<Promise<HealthStatus>>(undefined);
  const [status, setStatus] = useState<HealthStatus | "checking">("checking");

  useEffect(() => {
    check.current ??= api.checkHealth();
    let active = true;
    void check.current.then((result) => {
      if (active) setStatus(result);
    });
    return () => {
      active = false;
    };
  }, [api]);

  return status;
}
