/**
 * NEO-41 regression coverage — PublicProfileEditor's reactive stomp.
 *
 * The bug: this component is simultaneously a live view of
 * `getMyPublicProfile` and an editor for it. Its hydration effect ran on every
 * re-emit of that query and reset all 20 fields — and Convex's `useQuery` hands
 * back a fresh object on every reactive push, not only when the row's contents
 * change. So any push (this component's own save completing, a concurrent edit,
 * an unrelated reactivity wave) wiped whatever the operator was part-way
 * through typing. It is the NEO-36/38/39 controlled-input race in whole-form
 * shape, which is why the per-field `useReactiveField` primitive did not
 * already cover it.
 *
 * The fix is a form-level analogue of that hook's focus-guard: hydrate only
 * while the form is pristine, and treat any operator edit — typed or via a
 * "Fill" button — as taking ownership for the rest of the mount.
 *
 * These cases cannot be driven from Maestro (a flow cannot make the server push
 * mid-keystroke), so they live here.
 *
 * --- Mocking strategy ---
 * `convex/react` is module-mocked with `useQuery` routed by the (string-mocked)
 * query reference, mirroring CardDetailPanel.test.tsx. `currentProfile` is a
 * module-level handle the tests swap to simulate a reactive push, then force
 * through with RTL's `rerender`.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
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
const mockUpsert = vi.fn();
const mockUpload = vi.fn();
// NEO-810 — the preview runs the print's own flatten; canvas is not under test here.
const mockFlatten = vi.fn(async (raw: string | undefined) => (raw ? `flat:${raw}` : undefined));
vi.mock("@/lib/print/order-sticker-html", () => ({
  flattenLogo: (raw: string | undefined) => mockFlatten(raw),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: string) =>
    ref === "getMyPublicProfile" ? currentProfile : undefined,
  useMutation: () => mockUpsert,
  useAction: () => mockUpload,
}));

import PublicProfileEditor from "./PublicProfileEditor";

/** A fresh object each call — exactly what a Convex reactive push looks like. */
const profile = (over: Record<string, string> = {}) => ({
  username: "collector",
  displayName: "Collector",
  tagline: "Vintage baseball",
  venmoUsername: "collector-venmo",
  ebayUrl: "https://www.ebay.com/str/collector",
  ...over,
});

const tagline = () => screen.getByLabelText(/Tagline/i) as HTMLInputElement;
const displayName = () =>
  screen.getByLabelText(/Display Name/i) as HTMLInputElement;

beforeEach(() => {
  // `undefined` is "the query has not answered"; `null` is "no profile yet".
  currentProfile = null;
  mockUpsert.mockReset();
  mockUpload.mockReset();
  mockFlatten.mockClear();
});

describe("PublicProfileEditor — loading (NEO-764)", () => {
  it("shows a status and no editable fields until the query answers", () => {
    currentProfile = undefined;
    render(<PublicProfileEditor />);

    expect(screen.getByRole("status").textContent).toBe("Loading your profile…");
    expect(screen.queryByLabelText(/Tagline/i)).toBeNull();
    expect(screen.queryByLabelText(/Display Name/i)).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("mounts the form already filled in once the profile arrives", () => {
    currentProfile = undefined;
    const { rerender } = render(<PublicProfileEditor />);

    currentProfile = profile({ brandColor1: "#112233" });
    rerender(<PublicProfileEditor />);

    expect(screen.queryByText("Loading your profile…")).toBeNull();
    expect(tagline().value).toBe("Vintage baseball");
    expect(displayName().value).toBe("Collector");
    expect(
      (screen.getByLabelText("Brand hex code 1") as HTMLInputElement).value,
    ).toBe("#112233");
  });

  it("prefills every field on the very first render of a saved profile", () => {
    currentProfile = profile();
    render(<PublicProfileEditor />);

    expect(tagline().value).toBe("Vintage baseball");
    expect(displayName().value).toBe("Collector");
    expect((screen.getByLabelText(/^Username/) as HTMLInputElement).value).toBe(
      "collector",
    );
    expect(
      (screen.getByLabelText(/Venmo username/i) as HTMLInputElement).value,
    ).toBe("collector-venmo");
    expect(
      (screen.getByLabelText(/^eBay Store URL$/) as HTMLInputElement).value,
    ).toBe("https://www.ebay.com/str/collector");
  });

  it("shows empty fields and the default brand colours when there is no profile", () => {
    currentProfile = null;
    render(<PublicProfileEditor />);

    expect(screen.queryByText("Loading your profile…")).toBeNull();
    expect(tagline().value).toBe("");
    expect(displayName().value).toBe("");
    expect(
      (screen.getByLabelText("Brand hex code 1") as HTMLInputElement).value,
    ).toBe("#00D558");
    expect(
      (screen.getByLabelText("Brand hex code 2") as HTMLInputElement).value,
    ).toBe("#A44AFF");
  });
});

describe("PublicProfileEditor — hydration", () => {
  it("re-hydrates on a later push while the form is still pristine", () => {
    currentProfile = profile();
    const { rerender } = render(<PublicProfileEditor />);
    expect(tagline().value).toBe("Vintage baseball");

    currentProfile = profile({ tagline: "Changed elsewhere" });
    rerender(<PublicProfileEditor />);

    expect(tagline().value).toBe("Changed elsewhere");
  });
});

describe("PublicProfileEditor — reactive stomp guard", () => {
  it("does NOT overwrite a field the operator is typing in", () => {
    currentProfile = profile();
    const { rerender } = render(<PublicProfileEditor />);

    fireEvent.change(tagline(), { target: { value: "half-typed thought" } });

    // A reactive push lands mid-edit. Pre-fix this reset all 20 fields.
    currentProfile = profile({ tagline: "server value" });
    rerender(<PublicProfileEditor />);

    expect(tagline().value).toBe("half-typed thought");
  });

  it("protects OTHER fields too, not just the edited one", () => {
    // The stomp was whole-form: editing one field and having a push arrive
    // also reset every untouched field out from under the operator.
    currentProfile = profile();
    const { rerender } = render(<PublicProfileEditor />);

    fireEvent.change(tagline(), { target: { value: "mine" } });
    fireEvent.change(displayName(), { target: { value: "also mine" } });

    currentProfile = profile({ tagline: "server", displayName: "server" });
    rerender(<PublicProfileEditor />);

    expect(tagline().value).toBe("mine");
    expect(displayName().value).toBe("also mine");
  });

  it("survives repeated pushes, not just the first", () => {
    currentProfile = profile();
    const { rerender } = render(<PublicProfileEditor />);

    fireEvent.change(tagline(), { target: { value: "mine" } });

    for (const v of ["a", "b", "c"]) {
      currentProfile = profile({ tagline: v });
      rerender(<PublicProfileEditor />);
    }

    expect(tagline().value).toBe("mine");
  });

  it("treats a Fill-button write as an edit", () => {
    // Fill sets a field programmatically. If that did not mark the form dirty,
    // the next push would silently undo the value the operator just filled.
    currentProfile = profile();
    const { rerender } = render(<PublicProfileEditor />);

    // Every Fill button shares a title, so identify the Venmo one by the
    // inferred URL it renders as its label.
    fireEvent.click(screen.getByText("venmo.com/collector"));

    const venmo = screen.getByLabelText(/Venmo username/i) as HTMLInputElement;
    expect(venmo.value).toBe("collector");

    currentProfile = profile({ venmoUsername: "server-venmo" });
    rerender(<PublicProfileEditor />);

    expect(venmo.value).toBe("collector");
  });
});

/**
 * NEO-260 — the handles the two profile Maestro flows target.
 *
 * `profile/fill-profile-data.yaml` and `profile/util-fill-public-profile.yaml`
 * used to drive these fields by their DOM ids (`pub-ebay`, `pub-paypal`, …),
 * which no user can perceive. They now do what a person does: tap the VISIBLE
 * label, which focuses the input it names, then type. That only works while
 * every one of these labels is (a) correctly associated with its input and
 * (b) unambiguous — Maestro resolves a `text:` selector against the whole
 * route, and a second element answering to the same string sends the keystrokes
 * somewhere else.
 *
 * `getByLabelText` proves both at once: it throws on zero matches (association
 * broken) and on more than one (ambiguous). The patterns below are the flow
 * selectors, translated to JS regex — a Maestro `text:` match is full-string
 * anchored, so `"eBay Store URL"` becomes /^eBay Store URL$/ and
 * `".*PayPal username.*"` becomes /PayPal username/.
 */
describe("PublicProfileEditor — flow-facing labels", () => {
  const FLOW_SELECTORS: Array<[string, RegExp]> = [
    ["Username.*", /^Username/],
    ["Display Name", /^Display Name$/],
    ["Tagline", /^Tagline$/],
    ["eBay Store URL", /^eBay Store URL$/],
    ["BuySportsCards URL", /^BuySportsCards URL$/],
    ["Sportlots URL", /^Sportlots URL$/],
    ["MySlabs URL", /^MySlabs URL$/],
    [".*PayPal username.*", /PayPal username/],
    [".*PayPal email [(]Goods & Services[)].*", /PayPal email \(Goods & Services\)/],
    [".*Venmo username.*", /Venmo username/],
    [".*Cash App username.*", /Cash App username/],
    ["Twitter / X URL", /^Twitter \/ X URL$/],
    ["Instagram URL", /^Instagram URL$/],
    ["TikTok URL", /^TikTok URL$/],
  ];

  it.each(FLOW_SELECTORS)(
    "resolves the flow selector %s to exactly one input",
    (_selector, pattern) => {
      render(<PublicProfileEditor />);
      expect(screen.getByLabelText(pattern)).toBeInstanceOf(
        HTMLInputElement,
      );
    },
  );

  it("names the fields that have no visible label", () => {
    // The two hex boxes sit beside a colour swatch and carry no visible label,
    // so aria-label is the only way to name them. Deliberately NOT
    // "Brand color N hex": a Maestro `id:` selector is an unanchored regex
    // FIND, so that would make `id: "Brand color 1"` match the swatch AND the
    // text box.
    render(<PublicProfileEditor />);
    for (const name of [
      "Brand color 1",
      "Brand color 2",
      "Brand hex code 1",
      "Brand hex code 2",
    ]) {
      expect(screen.getByLabelText(name)).toBeInstanceOf(HTMLInputElement);
    }
  });
});

/**
 * NEO-843 — the username label is the address the page will live at, filled in
 * as the username is typed. An sr-only "Username: " leads it, so the field's
 * name still begins "Username" (the flow selectors above and the Playwright
 * specs depend on that).
 */
describe("PublicProfileEditor — username label (NEO-843)", () => {
  const usernameInput = () =>
    screen.getByLabelText(/^Username/) as HTMLInputElement;
  const labelText = () => document.querySelector('label[for="pub-username"]')!;
  const typeUsername = (value: string) =>
    fireEvent.change(usernameInput(), { target: { value } });

  it("shows the address with the word username until something is typed", () => {
    render(<PublicProfileEditor />);
    expect(labelText().textContent).toBe("Username: neonbinder.io/u/username");
    // The old parenthetical is gone.
    expect(screen.queryByText(/neonbinder\.com/)).toBeNull();
  });

  it("keeps an accessible name that begins Username, with proper spacing", () => {
    render(<PublicProfileEditor />);
    // happy-dom's name computation pads an inline span with a space that
    // Chromium does not (checked there: "Username: neonbinder.io/u/username"),
    // so the optional space is the DOM library's, not the markup's.
    expect(
      screen.getByRole("textbox", {
        name: /^Username: neonbinder\.io\/u\/ ?username$/,
      }),
    ).toBe(usernameInput());
    expect(screen.getByRole("textbox", { name: /^Username/ })).toBe(
      usernameInput(),
    );
  });

  it("follows what is typed, exactly", () => {
    render(<PublicProfileEditor />);
    typeUsername("coolcards");
    expect(labelText().textContent).toBe("Username: neonbinder.io/u/coolcards");
    typeUsername("cool-cards-9");
    expect(labelText().textContent).toBe(
      "Username: neonbinder.io/u/cool-cards-9",
    );
    expect(
      screen.getByRole("textbox", {
        name: /^Username: neonbinder\.io\/u\/ ?cool-cards-9$/,
      }),
    ).toBe(usernameInput());
  });

  it("reverts to the placeholder when the field is cleared", () => {
    currentProfile = profile();
    render(<PublicProfileEditor />);
    expect(labelText().textContent).toBe("Username: neonbinder.io/u/collector");
    typeUsername("");
    expect(labelText().textContent).toBe("Username: neonbinder.io/u/username");
  });

  it("reflects the sanitised value the input shows", () => {
    render(<PublicProfileEditor />);
    typeUsername("Cool Cards_9!");
    expect(usernameInput().value).toBe("coolcards9");
    expect(labelText().textContent).toBe("Username: neonbinder.io/u/coolcards9");
  });

  it("dims the placeholder word and not a typed name", () => {
    render(<PublicProfileEditor />);
    const word = () => labelText().lastElementChild as HTMLElement;
    expect(word().textContent).toBe("username");
    expect(word().className).toContain("text-ink-3");
    typeUsername("abc");
    expect(word().textContent).toBe("abc");
    expect(word().className).not.toContain("text-ink-3");
  });
});

/**
 * NEO-810 — the QR code logo: a second upload under the profile photo, a preview
 * of how the sticker prints it, upload on Save with kind "qrLogo", and remove.
 */
describe("PublicProfileEditor — QR code logo (NEO-810)", () => {
  const pick = (label: string, dataUrl: string) => {
    const input = screen.getByLabelText(label) as HTMLInputElement;
    const file = new File(["x"], "logo.png", { type: "image/png" });
    // FileReader result is a data URL of the file's bytes; mirror it for the assertion.
    fireEvent.change(input, { target: { files: [file] } });
    return dataUrl;
  };
  const staged = "data:application/octet-stream;base64,eA==";

  it("has its own labelled picker beside the photo's, distinct names", () => {
    render(<PublicProfileEditor />);
    expect(screen.getByRole("group", { name: "QR code logo" })).toBeTruthy();
    const qr = screen.getByLabelText("Choose QR logo") as HTMLInputElement;
    const photo = screen.getByLabelText("Choose photo") as HTMLInputElement;
    expect(qr.type).toBe("file");
    expect(qr).not.toBe(photo);
    expect(screen.queryByRole("button", { name: "Remove QR logo" })).toBeNull();
  });

  it("with no QR logo previews the main photo, flattened; with neither, nothing", async () => {
    currentProfile = profile({ photoUrl: "https://blob.test/main.png" });
    render(<PublicProfileEditor />);
    const img = await screen.findByAltText("QR sticker logo preview");
    expect(img.getAttribute("src")).toBe("flat:https://blob.test/main.png");
    expect(mockFlatten).toHaveBeenCalledWith("https://blob.test/main.png");
  });

  it("shows nothing in the preview when there is no image at all", () => {
    currentProfile = profile();
    render(<PublicProfileEditor />);
    expect(screen.queryByAltText("QR sticker logo preview")).toBeNull();
    expect(mockFlatten).not.toHaveBeenCalled();
  });

  it("previews the QR logo, not the photo, when both are set", async () => {
    currentProfile = profile({
      photoUrl: "https://blob.test/main.png",
      qrLogoUrl: "https://blob.test/qr.png",
    });
    render(<PublicProfileEditor />);
    const img = await screen.findByAltText("QR sticker logo preview");
    expect(img.getAttribute("src")).toBe("flat:https://blob.test/qr.png");
    expect(screen.getByRole("button", { name: "Remove QR logo" })).toBeTruthy();
  });

  it("stages a chosen file, previews it, and uploads it as a qrLogo on Save", async () => {
    currentProfile = profile({ photoUrl: "https://blob.test/main.png" });
    mockUpload.mockResolvedValue({ success: true, imageUrl: "https://blob.test/new-qr.png", message: "ok" });
    render(<PublicProfileEditor />);
    pick("Choose QR logo", staged);
    expect(await screen.findByText("QR logo staged — will upload on save")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByAltText("QR sticker logo preview").getAttribute("src")).toMatch(/^flat:data:/),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save Public Profile" }));
    await waitFor(() => expect(mockUpsert).toHaveBeenCalled());
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockUpload.mock.calls[0][0]).toMatchObject({ kind: "qrLogo" });
    expect(mockUpsert.mock.calls[0][0]).toMatchObject({
      photoUrl: "https://blob.test/main.png",
      qrLogoUrl: "https://blob.test/new-qr.png",
    });
  });

  it("falls back to the data URL when Blob storage isn't configured", async () => {
    currentProfile = profile();
    mockUpload.mockResolvedValue({ success: false, message: "Vercel Blob storage not configured" });
    render(<PublicProfileEditor />);
    pick("Choose QR logo", staged);
    await screen.findByText("QR logo staged — will upload on save");
    fireEvent.click(screen.getByRole("button", { name: "Save Public Profile" }));
    await waitFor(() => expect(mockUpsert).toHaveBeenCalled());
    expect(mockUpsert.mock.calls[0][0].qrLogoUrl).toMatch(/^data:/);
  });

  it("keeps the stored QR logo on a save that does not touch it, and uploads nothing", async () => {
    currentProfile = profile({ qrLogoUrl: "https://blob.test/qr.png" });
    render(<PublicProfileEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Save Public Profile" }));
    await waitFor(() => expect(mockUpsert).toHaveBeenCalled());
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockUpsert.mock.calls[0][0].qrLogoUrl).toBe("https://blob.test/qr.png");
  });

  it("Remove clears the QR logo on Save and the preview goes back to the photo", async () => {
    currentProfile = profile({
      photoUrl: "https://blob.test/main.png",
      qrLogoUrl: "https://blob.test/qr.png",
    });
    render(<PublicProfileEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Remove QR logo" }));
    expect(screen.queryByRole("button", { name: "Remove QR logo" })).toBeNull();
    await waitFor(() =>
      expect(screen.getByAltText("QR sticker logo preview").getAttribute("src")).toBe(
        "flat:https://blob.test/main.png",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save Public Profile" }));
    await waitFor(() => expect(mockUpsert).toHaveBeenCalled());
    // "" is the clear signal: an undefined arg never reaches the server.
    expect(mockUpsert.mock.calls[0][0].qrLogoUrl).toBe("");
    expect(mockUpsert.mock.calls[0][0].photoUrl).toBe("https://blob.test/main.png");
  });

  it("moves focus to the QR file picker when Remove unmounts", () => {
    currentProfile = profile({ qrLogoUrl: "https://blob.test/qr.png" });
    render(<PublicProfileEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Remove QR logo" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Choose QR logo"));
  });

  it("keeps an always-mounted status line that carries the staged text only when staged", async () => {
    currentProfile = profile();
    render(<PublicProfileEditor />);
    const group = screen.getByRole("group", { name: "QR code logo" });
    const status = group.querySelector('[role="status"]') as HTMLElement;
    expect(status).toBeTruthy();
    expect(status.textContent).toBe("");
    pick("Choose QR logo", staged);
    await waitFor(() => expect(status.textContent).toBe("QR logo staged — will upload on save"));
    expect(group.querySelector('[role="status"]')).toBe(status);
  });

  it("resets the file input after reading so the same file can be chosen again", async () => {
    currentProfile = profile({ qrLogoUrl: "https://blob.test/qr.png" });
    render(<PublicProfileEditor />);
    const input = screen.getByLabelText("Choose QR logo") as HTMLInputElement;
    const file = new File(["x"], "logo.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    let current = "logo.png";
    Object.defineProperty(input, "value", {
      configurable: true,
      get: () => current,
      set: (v: string) => {
        current = v;
      },
    });
    fireEvent.change(input);
    expect(current).toBe("");
  });

  it("a failed QR upload reports its message and does not save", async () => {
    currentProfile = profile();
    mockUpload.mockResolvedValue({ success: false, message: "Couldn't upload that photo. Try again." });
    render(<PublicProfileEditor />);
    pick("Choose QR logo", staged);
    await screen.findByText("QR logo staged — will upload on save");
    fireEvent.click(screen.getByRole("button", { name: "Save Public Profile" }));
    expect(await screen.findByText("Couldn't upload that photo. Try again.")).toBeTruthy();
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});
