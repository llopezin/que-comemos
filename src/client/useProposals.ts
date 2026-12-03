import { useCallback, useRef, useState } from "react";
import type { Api, ProposalsInput, ProposalsOutcome } from "./api";

export type ProposalsState =
  { status: "idle" } | { status: "loading" } | { status: "settled"; outcome: ProposalsOutcome };

export interface Proposals {
  state: ProposalsState;
  /** Sends a proposals request, replacing any previous outcome. */
  propose(input: ProposalsInput): void;
  /** Detener: aborts the request in flight and returns to idle, with no banner. */
  stop(): void;
}

/** One proposals request at a time, and what it ended in. */
export function useProposals(api: Api): Proposals {
  const [state, setState] = useState<ProposalsState>({ status: "idle" });
  const current = useRef<AbortController>(undefined);

  const propose = useCallback(
    (input: ProposalsInput) => {
      current.current?.abort();
      const controller = new AbortController();
      current.current = controller;
      setState({ status: "loading" });
      void api.proposeRecipes(input, controller.signal).then((outcome) => {
        if (current.current === controller) setState({ status: "settled", outcome });
      });
    },
    [api],
  );

  const stop = useCallback(() => {
    current.current?.abort();
    current.current = undefined;
    setState({ status: "idle" });
  }, []);

  return { state, propose, stop };
}
