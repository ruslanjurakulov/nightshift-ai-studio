import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ChannelNotFound from "../app/(app)/[channel]/not-found";
import { en } from "../lib/i18n/en";

const { getChannelContext, operatorLookup } = vi.hoisted(() => ({ getChannelContext: vi.fn(), operatorLookup: vi.fn() }));

vi.mock("@/lib/channels-server", () => ({ getChannelContext }));
vi.mock("@/lib/auth/org-roles", () => ({ operatorLookup }));
vi.mock("@/lib/i18n/server", async () => ({
  getDictionary: async () => ({ t: (await import("../lib/i18n/en")).en }),
}));

describe("an unavailable page inside an authenticated channel", () => {
  it.each([
    [false, "science-daily", "/science-daily/home"],
    [true, "history-desk", "/history-desk/command-center"],
    [true, "all-channels", "/all-channels/command-center"],
  ])("keeps the dashboard action in the resolved workspace for role %s (%s)", async (operator, slug, destination) => {
    getChannelContext.mockResolvedValue({ slug });
    operatorLookup.mockResolvedValue({ operator });

    const html = renderToStaticMarkup(await ChannelNotFound());
    expect(html).toContain(en.site.notFound.title);
    expect(html).toContain(en.ux.errorHome);
    expect(html).toContain(`href="${destination}"`);
    expect(html).not.toContain('href="/pricing"');
    expect(html).not.toContain('href="/login"');
  });
});
