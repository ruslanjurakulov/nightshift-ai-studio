// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { DataTable } from "@/components/owner-analytics/DataTable";
import { fmt } from "@/lib/i18n";
import { uz } from "@/lib/i18n/uz";
import { I18nContext } from "@/lib/i18n/public-context";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const table = { name: "cost-report-export", columns: ["Sana", "Jami"], rows: [["2026-12-01", 10]] };

it("exposes the named report table in a focusable region and retains the chart link target", () => {
  let resize = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  render(
    <I18nContext.Provider value={{ full: true, locale: "uz", t: uz, fmt, setLocale: vi.fn() }}>
      <DataTable table={table} id="costs" label="Xarajatlar" unknownText="Nomaʼlum" />
    </I18nContext.Provider>,
  );
  const region = screen.getByRole("region", { name: "Xarajatlar" });
  expect(region.classList.contains("oa-table-wrap")).toBe(true);
  expect(region.tabIndex).toBe(0);
  region.focus();
  expect(document.activeElement).toBe(region);
  expect(within(region).getByRole("table", { name: "Xarajatlar" })).toBeTruthy();
  expect(document.getElementById("costs-2026-12-01")).toBeTruthy();
  expect(region.hasAttribute("aria-describedby")).toBe(false);
  Object.defineProperties(region, {
    clientWidth: { get: () => 280 },
    scrollWidth: { get: () => 420 },
  });
  act(resize);
  const description = screen.getByText(uz.ownerConsole.facts.tableScrollHint);
  expect(description.hidden).toBe(false);
  expect(region.getAttribute("aria-describedby")).toBe(description.id);
  expect(document.activeElement).toBe(region);
});

it("keeps the empty message free of a table focus stop", () => {
  render(<DataTable table={{ ...table, rows: [] }} id="costs" label="Xarajatlar" unknownText="Nomaʼlum" emptyText="Maʼlumot yoʻq" />);
  expect(screen.getByText("Maʼlumot yoʻq")).toBeTruthy();
  expect(screen.queryByRole("region")).toBeNull();
});
