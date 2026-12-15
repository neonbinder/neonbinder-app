/**
 * NEO-843 — the Public Profile panel's "View profile" link sits beside the
 * title, opens the page in a new tab, and follows the SAVED username only.
 * The convex module is mocked the way PublicProfileEditor.test.tsx does it,
 * and the real editor is mounted so typing in it can be proven not to move
 * the link.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/convex/_generated/api", () => ({
  api: {
    publicProfile: {
      getMyPublicProfile: "getMyPublicProfile",
      checkUsernameAvailable: "checkUsernameAvailable",
      upsertPublicProfile: "upsertPublicProfile",
    },
    adapters: { gcs: { uploadProfilePhoto: "uploadProfilePhoto" } },
  },
}));

type Profile = Record<string, string | undefined> | null | undefined;
let currentProfile: Profile;

vi.mock("convex/react", () => ({
  useQuery: (ref: string) =>
    ref === "getMyPublicProfile" ? currentProfile : undefined,
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}));

vi.mock("@/lib/print/order-sticker-html", () => ({
  flattenLogo: async () => undefined,
}));

import PublicProfilePanel from "./page";

const renderPanel = () =>
  render(
    <MemoryRouter initialEntries={["/profile/public"]}>
      <PublicProfilePanel />
    </MemoryRouter>,
  );

beforeEach(() => {
  currentProfile = null;
});

describe("Public Profile panel — View profile link (NEO-843)", () => {
  it("links to the saved profile in a new tab, beside the title", () => {
    currentProfile = { username: "collector", displayName: "Collector" };
    renderPanel();

    const link = screen.getByRole("link", { name: "View profile" });
    expect(link.getAttribute("href")).toBe("/u/collector");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link).toHaveProperty("textContent", "View profile");
    expect(link.getAttribute("aria-describedby")).toBeTruthy();
    const hint = document.getElementById(
      link.getAttribute("aria-describedby")!,
    );
    expect(hint?.textContent).toBe("Opens in a new tab");

    // A sibling of the heading, not inside it.
    const heading = screen.getByRole("heading", {
      level: 2,
      name: "Public Profile",
    });
    expect(heading.contains(link)).toBe(false);
    expect(heading.parentElement).toBe(link.parentElement);
  });

  it("has no link when there is no saved username", () => {
    currentProfile = null;
    renderPanel();
    expect(screen.queryByRole("link", { name: "View profile" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Public Profile" })).toBeTruthy();
  });

  it("has no link while the profile is loading, and no helper text", () => {
    currentProfile = undefined;
    renderPanel();
    expect(screen.queryByRole("link", { name: "View profile" })).toBeNull();
    expect(screen.queryByText("Opens in a new tab")).toBeNull();
  });

  it("has no link for a profile row with no username", () => {
    currentProfile = { displayName: "Collector" };
    renderPanel();
    expect(screen.queryByRole("link", { name: "View profile" })).toBeNull();
  });

  it("keeps pointing at the saved username while a new one is typed", () => {
    currentProfile = { username: "collector" };
    renderPanel();

    fireEvent.change(screen.getByLabelText(/^Username/), {
      target: { value: "somebody-else" },
    });
    expect(
      screen.getByRole("link", { name: "View profile" }).getAttribute("href"),
    ).toBe("/u/collector");
  });

  it("no longer prints where the public page lives", () => {
    currentProfile = { username: "collector" };
    renderPanel();
    expect(screen.queryByText(/Your public collector page/)).toBeNull();
    expect(screen.queryByText(/neonbinder\.com/)).toBeNull();
    expect(screen.queryByText(/\[username\]/)).toBeNull();
  });
});
