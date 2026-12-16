import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { useRef, useState } from "react";
import CommonPrice from "./CommonPrice";
import CommonPriceHold from "./CommonPriceHold";
import { PageApiContext, type PageApi } from "../pageApi";
import { CollectionStoreContext, type CollectionActions, type CollectionData, type CollectionStoreValue } from "../data/store";
import { REAL_CAPABILITIES } from "../data/types";

/**
 * NEO-844 — the held action's note goes once the common price lands, and the
 * focused choice goes with it. The keyboard returns to the form's submit
 * button (the action that was held), never presses it, and never takes focus
 * the collector moved elsewhere. The store is a stub whose write waits on a
 * promise the test releases.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1" }) }));

const TITLE = "2024 Topps Chrome Base";

let release: () => void = () => {};
const submitted = vi.fn();

function Harness({ inForm = true, line = false }: { inForm?: boolean; line?: boolean }) {
  const [price, setPrice] = useState<number | null>(null);
  const holdRef = useRef<HTMLDivElement>(null);
  const pageApi: PageApi = {
    openCard: vi.fn(),
    goToChecklists: vi.fn(),
    openSuggestion: vi.fn(),
    notify: vi.fn(),
    inform: vi.fn(),
    undoLast: vi.fn(),
    run: vi.fn() as unknown as PageApi["run"],
  };
  const value = {
    kind: "convex",
    capabilities: REAL_CAPABILITIES,
    data: { useCommonPrices: () => (price === null ? {} : { base1: price }) } as unknown as CollectionData,
    actions: {
      setCommonPrice: async (_id: string, next: number | null) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        setPrice(next);
        return { undo: async () => {} };
      },
    } as unknown as CollectionActions,
  } as CollectionStoreValue;
  const body = (
    <>
      <button type="button">Elsewhere</button>
      {line ? (
        <CommonPrice variantId="base1" title={TITLE} />
      ) : (
        price === null && <CommonPriceHold variantId="base1" title={TITLE} holdRef={holdRef} />
      )}
      <button type="submit">Add to inventory</button>
    </>
  );
  return (
    <Theme>
      <CollectionStoreContext.Provider value={value}>
        <PageApiContext.Provider value={pageApi}>
          {inForm ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitted();
              }}
            >
              {body}
            </form>
          ) : (
            body
          )}
        </PageApiContext.Provider>
      </CollectionStoreContext.Provider>
    </Theme>
  );
}

const landed = () => act(async () => release());

afterEach(() => {
  cleanup();
  submitted.mockClear();
});

describe("CommonPriceHold focus", () => {
  it("a quick pick: focus returns to the held submit button once the note is gone, and nothing is pressed", async () => {
    render(<Harness />);
    const choice = screen.getByRole("button", { name: `Set the common price for ${TITLE} to 25¢` });
    act(() => choice.focus());
    expect(document.activeElement).toBe(choice);
    fireEvent.click(choice);
    await landed();
    expect(screen.queryByRole("group", { name: `Quick common prices for ${TITLE}` })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add to inventory" })));
    expect(submitted).not.toHaveBeenCalled();
  });

  it("a typed amount: Enter in the field sets it, and focus returns to the submit button", async () => {
    render(<Harness />);
    const other = screen.getByRole("button", { name: `Other common price for ${TITLE}` });
    fireEvent.click(other);
    const field = screen.getByRole("textbox", { name: "Common price" });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "0.40" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await landed();
    expect(screen.queryByRole("textbox", { name: "Common price" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add to inventory" })));
    expect(submitted).not.toHaveBeenCalled();
  });

  it("focus the collector moved elsewhere before the price landed stays there", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: `Set the common price for ${TITLE} to 18¢` }));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    await landed();
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(document.activeElement).toBe(elsewhere);
  });

  it("focus that was never in the note is left alone", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: `Set the common price for ${TITLE} to 99¢` }));
    await landed();
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(document.activeElement).toBe(document.body);
  });

  it("outside a form there is no held submit to return to, and nothing is taken", async () => {
    render(<Harness inForm={false} />);
    const choice = screen.getByRole("button", { name: `Set the common price for ${TITLE} to 25¢` });
    act(() => choice.focus());
    fireEvent.click(choice);
    await landed();
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(document.activeElement).toBe(document.body);
  });

  it("on the checklist's own line, where the price stays, a quick pick lands the keyboard on Change", async () => {
    render(<Harness line />);
    const choice = screen.getByRole("button", { name: `Set the common price for ${TITLE} to 25¢` });
    act(() => choice.focus());
    fireEvent.click(choice);
    await landed();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: `Change the common price for ${TITLE}` })),
    );
    expect(submitted).not.toHaveBeenCalled();
  });

  it("the note is a named group that holds the choices, and the choices are read with its words", () => {
    render(<Harness />);
    const note = screen.getByRole("group", { name: "Price tag first" });
    const choices = screen.getByRole("group", { name: `Quick common prices for ${TITLE}` });
    expect(note.contains(choices)).toBe(true);
    const words = document.getElementById(choices.getAttribute("aria-describedby") ?? "");
    expect(words?.textContent).toBe(`Price tag first! ${TITLE} has no common price yet. Set one to put it in a box.`);
  });
});
