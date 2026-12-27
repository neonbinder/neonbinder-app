/**
 * NEO-973 — where the keyboard goes back to after the take-down warning
 * (`./TakeDownDialog`). By the time it closes, the control that started the
 * write may have been redrawn: an optimistic update takes a row away and a
 * refusal puts it back as a new element. So what is remembered is the element
 * and how to find it again.
 */

export interface FocusOrigin {
  el: HTMLElement;
  /** `aria-label`, else a `data-copy-*` mark, else its words. */
  find: { attr: string; value: string } | { text: string };
  /** The landmarks around it, nearest first. */
  homes: HTMLElement[];
}

const HOMES = 'section, article, [role="dialog"], [data-focus-home]';

export function captureOrigin(): FocusOrigin | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  const label = el.getAttribute("aria-label");
  const mark = Array.from(el.attributes).find((a) => a.name.startsWith("data-copy-"));
  const homes: HTMLElement[] = [];
  for (let at = el.parentElement; at; at = at.parentElement) {
    if (at.matches(HOMES)) homes.push(at);
  }
  return {
    el,
    find: label
      ? { attr: "aria-label", value: label }
      : mark
        ? { attr: mark.name, value: mark.value }
        : { text: el.textContent?.trim() ?? "" },
    homes,
  };
}

/** The control as it is on the page now: itself, or the one element that reads as it did. */
function findAgain({ el, find }: FocusOrigin): HTMLElement | null {
  if (el.isConnected) return el;
  if ("text" in find && !find.text) return null;
  const same = Array.from(document.getElementsByTagName(el.tagName)).filter(
    (other): other is HTMLElement =>
      other instanceof HTMLElement &&
      !other.closest("[inert]") &&
      ("attr" in find ? other.getAttribute(find.attr) === find.value : other.textContent?.trim() === find.text),
  );
  return same.length === 1 ? same[0] : null;
}

function focusIsFree(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
}

function take(target: HTMLElement): boolean {
  if (!target.hasAttribute("tabindex") && target.tabIndex < 0) target.tabIndex = -1;
  target.focus();
  return document.activeElement === target;
}

/** The keyboard fell to the page: onto the heading of the nearest landmark still standing. */
export function keepFocusOnPage(origin: FocusOrigin | null): void {
  if (!origin || !focusIsFree()) return;
  for (const home of origin.homes) {
    if (!home.isConnected || home.closest("[inert]")) continue;
    if (take(home.querySelector<HTMLElement>("h1, h2, h3") ?? home)) return;
  }
  const heading = document.querySelector<HTMLElement>("h1");
  if (heading && !heading.closest("[inert]")) take(heading);
}

/** Back to the control that started the write. */
export function restoreOrigin(origin: FocusOrigin | null): void {
  if (!origin) return;
  const target = findAgain(origin);
  if (target && take(target)) return;
  keepFocusOnPage(origin);
}
