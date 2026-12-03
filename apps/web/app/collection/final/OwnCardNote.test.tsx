/**
 * NEO-361 / NEO-720 — what the card drawer says about a card the collector
 * owns that NB doesn't have, by where its request stands: waiting, declined by
 * the crew, or closed by the collector themselves (never "we didn't add it").
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import OwnCardNote from "./OwnCardNote";

afterEach(cleanup);

describe("OwnCardNote", () => {
  it("waiting: asked, and theirs to file meanwhile", () => {
    render(<OwnCardNote own={{ status: "waiting", nbSet: true }} />);
    expect(screen.getByText("You asked us to add it. It's yours to file in the meantime.")).toBeTruthy();
  });

  it("declined: we didn't add it", () => {
    render(<OwnCardNote own={{ status: "declined", nbSet: true }} />);
    expect(screen.getByText("We didn't add it to the catalog. It stays yours, just for you.")).toBeTruthy();
  });

  it("closed by the collector: it doesn't read as waiting or as a decline", () => {
    render(<OwnCardNote own={{ status: "closed", nbSet: true }} />);
    expect(screen.getByText("You closed that request. It stays yours, just for you.")).toBeTruthy();
    expect(screen.queryByText(/You asked us to add it/)).toBeNull();
    expect(screen.queryByText(/We didn't add it/)).toBeNull();
  });

  it("a public share page never learns the status: no line", () => {
    render(<OwnCardNote own={{ nbSet: true }} />);
    expect(screen.queryByText(/stays yours|yours to file/)).toBeNull();
  });
});
