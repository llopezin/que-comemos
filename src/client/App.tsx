import { useEffect } from "react";

export function App() {
  useEffect(() => {
    void fetch("/api/health");
  }, []);

  return (
    <main>
      <h1>¿Qué cocino con esto?</h1>
    </main>
  );
}
