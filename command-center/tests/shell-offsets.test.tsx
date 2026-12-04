// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShellOffsets } from "@/components/shell/ShellOffsets";

const route = vi.hoisted(() => ({ path: "/chronos/channels" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.path }));

const offset = () => document.documentElement.style.getPropertyValue("--ns-shell-h");

function stubMeasurements(viewport: number, heights: Record<string, number>) {
  vi.stubGlobal("innerHeight", viewport);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { height: heights[this.id] ?? 0 } as DOMRect;
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  route.path = "/chronos/channels";
});

describe("authenticated shell offsets", () => {
  it("lets an oversized operator header scroll and remeasures when room returns", () => {
    stubMeasurements(320, { operator: 297 });
    const { container } = render(<><header id="operator" data-operator-topbar="" /><ShellOffsets /></>);
    const header = container.querySelector("header")!;
    expect(header.hasAttribute("data-operator-topbar-sticky")).toBe(false);
    expect(offset()).toBe("0px");

    vi.stubGlobal("innerHeight", 900);
    act(() => window.dispatchEvent(new Event("resize")));
    expect(header.hasAttribute("data-operator-topbar-sticky")).toBe(true);
    expect(offset()).toBe("297px");
  });

  it("reconnects to the operator header after a client navigation out of Studio", () => {
    stubMeasurements(900, { operator: 85, studio: 200 });
    const view = render(<><header key="operator" id="operator" data-operator-topbar="" /><ShellOffsets /></>);
    expect(offset()).toBe("85px");

    route.path = "/chronos/studio";
    view.rerender(<><header key="studio" id="studio" className="sticky" data-studio-bar="" /><ShellOffsets /></>);
    expect(offset()).toBe("");
    expect(view.container.querySelector("header")!.hasAttribute("data-operator-topbar-sticky")).toBe(false);

    route.path = "/chronos/channels";
    view.rerender(<><header key="operator" id="operator" data-operator-topbar="" /><ShellOffsets /></>);
    expect(offset()).toBe("85px");
  });

  it("keeps publishing the existing sticky customer offset", () => {
    stubMeasurements(320, { customer: 137 });
    const { container } = render(<><header id="customer" data-customer-topbar="" /><ShellOffsets /></>);
    expect(container.querySelector("header")!.hasAttribute("data-operator-topbar-sticky")).toBe(false);
    expect(offset()).toBe("137px");
  });
});
