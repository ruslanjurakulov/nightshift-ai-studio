// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { DataTable } from "@/components/owner-analytics/DataTable";

afterEach(cleanup);

const table = { name: "cost-report-export", columns: ["Sana", "Jami"], rows: [["2026-12-01", 10]] };

it("exposes the named report table in a focusable region and retains the chart link target", () => {
  render(<DataTable table={table} id="costs" label="Xarajatlar" unknownText="Nomaʼlum" />);
  const region = screen.getByRole("region", { name: "Xarajatlar" });
  expect(region.tabIndex).toBe(0);
  region.focus();
  expect(document.activeElement).toBe(region);
  expect(within(region).getByRole("table", { name: "Xarajatlar" })).toBeTruthy();
  expect(document.getElementById("costs-2026-12-01")).toBeTruthy();
});

it("keeps the empty message free of a table focus stop", () => {
  render(<DataTable table={{ ...table, rows: [] }} id="costs" label="Xarajatlar" unknownText="Nomaʼlum" emptyText="Maʼlumot yoʻq" />);
  expect(screen.getByText("Maʼlumot yoʻq")).toBeTruthy();
  expect(screen.queryByRole("region")).toBeNull();
});

it("keeps all rows when labels repeat and gives the chart anchor to the first matching row", () => {
  const rows = [["Creator", 10], ["Creator", 20], ["Studio", 30]];
  render(<DataTable table={{ ...table, rows }} id="plans" label="Tariflar" unknownText="Nomaʼlum" />);
  const tableElement = screen.getByRole("table", { name: "Tariflar" });
  const anchors = tableElement.querySelectorAll<HTMLTableRowElement>("tr[id='plans-Creator']");

  expect(within(tableElement).getAllByRole("rowheader", { name: "Creator" })).toHaveLength(2);
  expect(anchors).toHaveLength(1);
  expect(within(anchors[0]).getByText("10")).toBeTruthy();
  expect(tableElement.querySelector("tr[id='plans-Studio']")).toBeTruthy();
});
