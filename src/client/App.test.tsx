import { screen, within } from "@testing-library/react";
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
});
