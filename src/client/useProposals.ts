import { useCallback, useRef, useState } from "react";
import type { ProposalsRequest } from "../shared/proposals";
import type { Api, ProposalsOutcome } from "./api";

export type ProposalsState =
  | { status: "idle" }
  /** `request` changes with every Proponer, so a new request restarts the loading state. */
  | { status: "loading"; request: number }
  | { status: "settled"; outcome: ProposalsOutcome };

export interface Proposals {
  state: ProposalsState;
  /** Sends a proposals request, replacing any previous outcome. */
  propose(input: ProposalsRequest): void;
  /** Detener: aborts the request in flight and returns to idle, with no banner. */
  stop(): void;
}

/** One proposals request at a time, and what it ended in. */
export function useProposals(api: Api): Proposals {
  const [state, setState] = useState<ProposalsState>({ status: "idle" });
  const current = useRef<AbortController>(undefined);
  const requests = useRef(0);

  const propose = useCallback(
    (input: ProposalsRequest) => {
      current.current?.abort();
      const controller = new AbortController();
      current.current = controller;
      requests.current += 1;
      setState({ status: "loading", request: requests.current });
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
