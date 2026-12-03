import { useEffect, useState } from "react";

/** From this many seconds, a slow answer gets its own message. */
export const SLOW_AFTER_SECONDS = 20;

const SKELETON_CARDS = 3;

/**
 * While proposals load: skeleton mini-cards, the elapsed seconds and Detener,
 * all from the first second, then the slow message. Elapsed time is computed
 * here on the client, from when loading started.
 */
export function Loading({ onStop }: { onStop: () => void }) {
  const seconds = useElapsedSeconds();
  return (
    <section className="loading" aria-busy="true" aria-label="Buscando recetas">
      <p className="loading-status">
        <span>Buscando recetas…</span> <span className="elapsed">{`${String(seconds)} s`}</span>
      </p>
      {seconds >= SLOW_AFTER_SECONDS && (
        <p role="status" className="loading-slow">
          {`Está tardando más de lo normal (${String(seconds)} s). Puedes esperar o detenerlo.`}
        </p>
      )}
      <button type="button" onClick={onStop}>
        Detener
      </button>
      <ul className="proposal-grid" aria-label="Propuestas en camino">
        {Array.from({ length: SKELETON_CARDS }, (_, index) => (
          <li key={index}>
            <div className="mini-card mini-card-skeleton" />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Whole seconds since the component mounted, ticking every second. */
function useElapsedSeconds(): number {
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  return Math.floor((now - startedAt) / 1000);
}
