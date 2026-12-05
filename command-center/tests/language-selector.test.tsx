// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// The header's language menu, by keyboard (Pixel on #910): Escape must hand focus back to the button that opened the
// list, or a keyboard user is dropped on <body> and starts again from the skip link.
const setLocale = vi.fn();
vi.mock("@/lib/i18n/public-context", () => ({
  usePublicI18n: () => ({ locale: "ru", setLocale, t: { common: { language: "Language" } } }),
}));

import { LanguageSelector } from "@/components/LanguageSelector";
import { LOCALES } from "@/lib/i18n/core";

afterEach(cleanup);

describe("LanguageSelector", () => {
  it("returns focus to its button when Escape closes the list", () => {
    render(<LanguageSelector />);
    const button = screen.getByRole("button", { name: "Language" });
    fireEvent.click(button);
    expect(screen.getByRole("listbox")).toBeTruthy();
    screen.getAllByRole("option")[0].focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("names Uzbek with the Uzbek okina, not an ASCII apostrophe", () => {
    const uz = LOCALES.find((l) => l.code === "uz");
    expect(uz?.label).toBe("Oʻzbek");
  });
});
