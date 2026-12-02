// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OwnerToolLink } from "@/components/owner-console/OwnerToolLink";
import { ownerFactsEn } from "@/lib/i18n/owner-console/facts-en";
import { ownerFactsRu } from "@/lib/i18n/owner-console/facts-ru";
import { ownerFactsUz } from "@/lib/i18n/owner-console/facts-uz";

const state = vi.hoisted(() => ({ pending: false }));
vi.mock("next/link", () => ({
  default: ({ prefetch, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => (
    <a data-prefetch={prefetch} {...props} />
  ),
  useLinkStatus: () => state,
}));

afterEach(() => {
  cleanup();
  state.pending = false;
});

describe("Owner tool navigation feedback", () => {
  it.each([
    ["en", ownerFactsEn, "Opening page…"],
    ["uz", ownerFactsUz, "Sahifa ochilmoqda…"],
    ["ru", ownerFactsRu, "Открываем страницу…"],
  ] as const)("announces activity in %s while keeping the same link name", (_locale, copy, message) => {
    const href = "/owner/settings/tools/audit?view=recent";
    const renderLink = () => (
      <OwnerToolLink href={href} label="Audit log" opening={copy.openingTool} prefetch={false} />
    );
    const { rerender } = render(renderLink());
    const link = screen.getByRole("link", { name: "Audit log" });
    const notice = within(link).getByRole("status");
    expect(link.getAttribute("href")).toBe(href);
    expect(link.getAttribute("data-prefetch")).toBe("false");
    expect(notice.textContent).toBe("");

    state.pending = true;
    rerender(renderLink());
    expect(notice.textContent).toBe(message);
    expect(screen.getByRole("link", { name: "Audit log" })).toBe(link);

    state.pending = false;
    rerender(renderLink());
    expect(notice.textContent).toBe("");
  });
});
