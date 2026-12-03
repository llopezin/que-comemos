import type { ProposalsErrorKind } from "../shared/proposals";
import { useContext } from "react";
import type { ProposalsOutcome } from "./api";
import { UsageLimitContext } from "./usage-limit";

/** The proposals outcomes that end in a red banner. */
export type Failure =
  | { type: "error"; kind: ProposalsErrorKind }
  | Extract<ProposalsOutcome, { type: "unavailable" | "cut" | "network" }>;

interface BannerCopy {
  message: string;
  /** Whether sending the same list again may help. A refusal asks to rephrase instead. */
  retry: boolean;
}

const GENERIC: BannerCopy = {
  message: "No hemos podido completar la petición. Tu lista sigue aquí.",
  retry: true,
};

const ERROR_COPY: Record<ProposalsErrorKind, BannerCopy> = {
  overloaded: {
    message:
      "Claude está saturado ahora mismo. Tu lista sigue aquí: prueba otra vez en un momento.",
    retry: true,
  },
  timeout: {
    message: "Claude no ha respondido a tiempo y hemos cancelado la petición. Tu lista sigue aquí.",
    retry: true,
  },
  invalid_output: {
    message:
      "Claude ha devuelto recetas incompletas dos veces seguidas. Prueba otra vez o cambia un poco la lista.",
    retry: true,
  },
  refusal: {
    message:
      "Claude no ha propuesto recetas con esta lista. Prueba a escribirla de otra forma o añadir ingredientes.",
    retry: false,
  },
};

/** The red banner at the top of the main area when a proposal fails. The list is always kept. */
export function FailureBanner({ failure, onRetry }: { failure: Failure; onRetry: () => void }) {
  const copy = failure.type === "error" ? ERROR_COPY[failure.kind] : GENERIC;
  /** Disabled, as Proponer is, while our usage limit is hit. */
  const { active } = useContext(UsageLimitContext);
  return (
    <div role="alert" className="banner banner-red">
      <p>{copy.message}</p>
      {copy.retry && (
        <button type="button" onClick={onRetry} disabled={active !== undefined}>
          Reintentar
        </button>
      )}
    </div>
  );
}
