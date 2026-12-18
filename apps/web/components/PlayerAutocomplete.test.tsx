import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../convex/_generated/api", () => ({
  api: { players: { search: "players.search" } },
}));
vi.mock("convex/react", () => ({ useQuery: () => undefined }));

import { PlayerAutocomplete } from "./PlayerAutocomplete";

/** NEO-856 — a caller's refusal can be tied to the search field. */
describe("PlayerAutocomplete a11y pass-through", () => {
  it("sets aria-invalid and aria-describedby on the search field when asked to", () => {
    render(
      <PlayerAutocomplete
        onSelect={() => {}}
        label="Find a player"
        aria-invalid
        aria-describedby="why"
      />,
    );
    const field = screen.getByRole("combobox", { name: "Find a player" });
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe("why");
  });

  it("sets neither by default", () => {
    render(<PlayerAutocomplete onSelect={() => {}} label="Find a player" />);
    const field = screen.getByRole("combobox", { name: "Find a player" });
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(field.getAttribute("aria-describedby")).toBeNull();
  });
});
