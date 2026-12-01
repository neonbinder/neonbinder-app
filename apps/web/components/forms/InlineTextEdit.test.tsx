/**
 * NEO-706 — the shared inline text edit: a pencil that opens a field holding the
 * current text. Enter / blur save, Esc cancels, an unchanged or emptied field
 * closes without a write, a refusal keeps the field open.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import InlineTextEdit, { type InlineTextEditHandle } from "./InlineTextEdit";

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

function setup(props: Partial<Parameters<typeof InlineTextEdit>[0]> = {}) {
  const onSave = vi.fn(async (_v: string) => {});
  const utils = render(
    <InlineTextEdit currentValue="Old text" onSave={onSave} editLabel="Edit it" fieldLabel="The text" {...props} />,
  );
  return { onSave, ...utils };
}
const pencil = () => screen.getByRole("button", { name: "Edit it" });
const open = () => {
  fireEvent.click(pencil());
  return screen.getByRole("textbox", { name: "The text" }) as HTMLTextAreaElement;
};
const type = (field: HTMLTextAreaElement, value: string) => {
  fireEvent.change(field, { target: { value } });
};

describe("InlineTextEdit", () => {
  it("opens holding the current text verbatim, focused with the caret at the end", () => {
    setup({ currentValue: "  Mike  Trout " });
    const field = open();
    expect(field.value).toBe("  Mike  Trout ");
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(field.value.length);
  });

  it("saves the trimmed text on Enter and closes", async () => {
    const { onSave } = setup();
    const field = open();
    type(field, "  New text ");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(onSave).toHaveBeenCalledExactlyOnceWith("New text");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("cancels on Escape without saving and puts focus back on the pencil", async () => {
    const { onSave } = setup();
    const field = open();
    type(field, "Typed");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(pencil());
    expect(onSave).not.toHaveBeenCalled();
  });

  it("saves on blur", async () => {
    const { onSave } = setup();
    const field = open();
    type(field, "Blurred");
    await act(async () => {
      fireEvent.blur(field);
    });
    expect(onSave).toHaveBeenCalledExactlyOnceWith("Blurred");
  });

  it("does not call onSave for unchanged text, and closes", async () => {
    const { onSave } = setup();
    const field = open();
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("does not call onSave for emptied text, and closes", async () => {
    const { onSave } = setup();
    const field = open();
    type(field, "   ");
    await act(async () => {
      fireEvent.blur(field);
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("turns line breaks into single spaces", async () => {
    const { onSave } = setup();
    const field = open();
    type(field, "One\r\n\nTwo\nThree");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(onSave).toHaveBeenCalledWith("One Two Three");
  });

  it("saves on an Android insertLineBreak beforeinput instead of adding a line", async () => {
    const { onSave } = setup();
    const field = open();
    type(field, "Soft keyboard");
    await act(async () => {
      field.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertLineBreak", cancelable: true }));
    });
    expect(onSave).toHaveBeenCalledExactlyOnceWith("Soft keyboard");
  });

  it("does not save on an Enter that confirms an IME composition", async () => {
    const { onSave } = setup();
    const field = open();
    type(field, "かな");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("shows a rejected save as an alert with describeError's text and keeps the field open on what was typed", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("raw"));
    setup({ onSave, describeError: () => "Couldn't save that. Try again." });
    const field = open();
    type(field, "Refused");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(screen.getByRole("alert").textContent).toBe("Couldn't save that. Try again.");
    const still = screen.getByRole("textbox", { name: "The text" }) as HTMLTextAreaElement;
    expect(still.value).toBe("Refused");
    expect(still.getAttribute("aria-invalid")).toBe("true");
    expect(still.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  });

  it("falls back to the error's message when no describeError is given", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("Name taken"));
    setup({ onSave });
    const field = open();
    type(field, "Refused");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(screen.getByRole("alert").textContent).toBe("Name taken");
  });

  it("clears the refusal once the operator edits", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("Nope"));
    setup({ onSave });
    const field = open();
    type(field, "Refused");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    type(screen.getByRole("textbox") as HTMLTextAreaElement, "Refused again");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores a press on an ariaDisabled pencil but keeps it focusable", () => {
    setup({ ariaDisabled: true });
    fireEvent.click(pencil());
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(pencil().getAttribute("aria-disabled")).toBe("true");
    expect((pencil() as HTMLButtonElement).disabled).toBe(false);
  });

  it("describes the pencil with the host's text id", () => {
    setup({ describedBy: "why-held" });
    expect(pencil().getAttribute("aria-describedby")).toBe("why-held");
  });

  it("does not refocus the pencil after a save when the host passes onSaved", async () => {
    const onSaved = vi.fn();
    const { onSave } = setup({ onSaved });
    const field = open();
    type(field, "Saved");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(onSave).toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(pencil());
  });

  it("refocuses the pencil after a save when no onSaved is given", async () => {
    setup();
    const field = open();
    type(field, "Saved");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(document.activeElement).toBe(pencil());
  });

  it("still refocuses the pencil after Escape when the host passes onSaved", () => {
    const onSaved = vi.fn();
    setup({ onSaved });
    const field = open();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).toBe(pencil());
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("the cancel handle closes an open field without saving", () => {
    const ref = createRef<InlineTextEditHandle>();
    const { onSave } = setup({ ref });
    const field = open();
    type(field, "Typed");
    act(() => ref.current?.cancel());
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("the focusField handle puts focus in the open field", () => {
    const ref = createRef<InlineTextEditHandle>();
    setup({ ref });
    const field = open();
    field.blur();
    act(() => ref.current?.focusField());
    expect(document.activeElement).toBe(field);
  });

  it("reports busy while open or saving, and false when closed and on unmount", async () => {
    const onBusyChange = vi.fn();
    const write = deferred<void>();
    const { onSave, unmount } = setup({ onBusyChange });
    onSave.mockReturnValue(write.promise);
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
    const field = open();
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    type(field, "Slow");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    await act(async () => write.resolve());
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
    open();
    unmount();
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  describe("adversarial", () => {
    it("a double Enter while the save is in flight writes once", async () => {
      const write = deferred<void>();
      const { onSave } = setup();
      onSave.mockReturnValue(write.promise);
      const field = open();
      type(field, "Twice");
      await act(async () => {
        fireEvent.keyDown(field, { key: "Enter" });
      });
      await act(async () => {
        fireEvent.keyDown(field, { key: "Enter" });
      });
      await act(async () => write.resolve());
      expect(onSave).toHaveBeenCalledTimes(1);
    });

    it("Escape then the blur the unmount causes does not save", async () => {
      const { onSave } = setup();
      const field = open();
      type(field, "Abandoned");
      fireEvent.keyDown(field, { key: "Escape" });
      fireEvent.blur(field);
      await act(async () => {});
      expect(onSave).not.toHaveBeenCalled();
    });

    it("Enter then a blur while the save is in flight writes once", async () => {
      const write = deferred<void>();
      const { onSave } = setup();
      onSave.mockReturnValue(write.promise);
      const field = open();
      type(field, "Once");
      await act(async () => {
        fireEvent.keyDown(field, { key: "Enter" });
      });
      await act(async () => {
        fireEvent.blur(field);
      });
      await act(async () => write.resolve());
      expect(onSave).toHaveBeenCalledTimes(1);
    });

    it("a save that resolves after the control unmounts does not throw or call onSaved twice", async () => {
      const write = deferred<void>();
      const onSaved = vi.fn();
      const { onSave, unmount } = setup({ onSaved });
      onSave.mockReturnValue(write.promise);
      const field = open();
      type(field, "Racing");
      await act(async () => {
        fireEvent.keyDown(field, { key: "Enter" });
      });
      unmount();
      await act(async () => write.resolve());
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onSaved.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it("a refused save followed by Escape closes with the old text restored on reopen", async () => {
      const onSave = vi.fn().mockRejectedValue(new Error("Nope"));
      setup({ onSave });
      const field = open();
      type(field, "Refused");
      await act(async () => {
        fireEvent.keyDown(field, { key: "Enter" });
      });
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(open().value).toBe("Old text");
    });
  });
});
