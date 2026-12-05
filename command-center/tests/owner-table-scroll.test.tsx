// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { OwnerTableScroll } from "../components/owner-console/OwnerTableScroll";
import { fmt } from "../lib/i18n";
import { en } from "../lib/i18n/en";
import { I18nContext } from "../lib/i18n/public-context";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("describes a wide table, then removes the hint when it fits", () => {
  let resize = () => {};
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  const scrollRef = createRef<HTMLDivElement>();
  const { unmount } = render(
    <I18nContext.Provider value={{ full: true, locale: "en", t: en, fmt, setLocale: vi.fn() }}>
      <OwnerTableScroll caption="Providers" scrollRef={scrollRef}>
        <table><tbody><tr><td>Current balance</td></tr></tbody></table>
      </OwnerTableScroll>
    </I18nContext.Provider>,
  );
  const port = screen.getByRole("region", { name: "Providers" });
  const hint = screen.getByText(en.ownerConsole.facts.tableScrollHint);
  expect(scrollRef.current).toBe(port);
  expect(observe).toHaveBeenCalledWith(port);
  expect(observe).toHaveBeenCalledWith(screen.getByRole("table"));
  expect(hint.hidden).toBe(true);

  let width = 280;
  Object.defineProperties(port, {
    clientWidth: { get: () => width },
    scrollWidth: { get: () => 590 },
  });
  act(resize);
  expect(hint.hidden).toBe(false);
  expect(port.getAttribute("aria-describedby")).toBe(hint.id);
  expect(port.tabIndex).toBe(0);

  width = 590;
  act(resize);
  expect(hint.hidden).toBe(true);
  expect(port.hasAttribute("aria-describedby")).toBe(false);
  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(scrollRef.current).toBeNull();
});
