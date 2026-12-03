import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderApp } from "../../test/support/render-app";

describe("Mesa de trabajo shell", () => {
  it("renders the header, the sidebar regions and the main area", () => {
    renderApp();

    const header = screen.getByRole("banner");
    within(header).getByRole("heading", { level: 1, name: "¿Qué cocino con esto?" });
    const sidebar = screen.getByRole("complementary");
    within(sidebar).getByRole("region", { name: "Lo que tienes" });
    within(sidebar).getByRole("region", { name: "Alergias e intolerancias" });
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("calls /api/health once on load, and success shows nothing", async () => {
    const { requests } = renderApp();

    await waitFor(() => {
      expect(requests).toEqual([{ method: "GET", path: "/api/health" }]);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  const UNREACHABLE = "No podemos conectar con el servidor. Prueba a recargar la página.";

  it("shows the Spanish line when health answers non-200", async () => {
    const { requests } = renderApp({
      network: async (request, forward) => {
        await forward(request);
        return new Response("unavailable", { status: 503 });
      },
    });

    expect((await screen.findByRole("alert")).textContent).toBe(UNREACHABLE);
    expect(requests).toEqual([{ method: "GET", path: "/api/health" }]);
  });

  it("shows the Spanish line when health hits a network error", async () => {
    renderApp({ network: () => Promise.reject(new TypeError("fetch failed")) });

    expect((await screen.findByRole("alert")).textContent).toBe(UNREACHABLE);
  });
});
