// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainDashboard } from "@/components/brain/BrainDashboard";
import { PresetGallery } from "@/components/studio/PresetGallery";
import { coerceFacts } from "@/lib/brain/dashboard";
import { dictionaries } from "@/lib/i18n";
import { I18nProvider } from "@/lib/i18n/context";
import { STYLE_PRESETS } from "@/lib/stylePresets";

const { readBack } = vi.hoisted(() => ({ readBack: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: () => ({ update: () => ({ eq: () => ({ select: () => ({ maybeSingle: readBack }) }) }) }),
  }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/science/brain", useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { cleanup(); readBack.mockReset(); });

describe("Brand look workspace permissions", () => {
  it.each(["en", "ru", "uz"] as const)("keeps the current channel style and gallery visible in %s for a viewer", (locale) => {
    const t = dictionaries[locale].studio;
    render(<I18nProvider locale={locale}><PresetGallery canEdit={false} channelId="science" currentStyle={STYLE_PRESETS[0].id} agentConfig={{}} /></I18nProvider>);
    expect(screen.getByText(t.currentBadge)).toBeTruthy();
    expect(screen.getByText(t.presetsReadOnly)).toBeTruthy();
    expect(screen.queryByRole("button", { name: t.applyBtn })).toBeNull();
    expect(screen.getByText(STYLE_PRESETS[1].name)).toBeTruthy();
  });

  it("marks only a confirmed channel update as applied", async () => {
    const t = dictionaries.en.studio;
    readBack.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: { channel_id: "science" }, error: null });
    render(<I18nProvider locale="en"><PresetGallery canEdit channelId="science" currentStyle="" agentConfig={{}} /></I18nProvider>);
    const apply = screen.getAllByRole("button", { name: t.applyBtn })[0];
    fireEvent.click(apply);
    expect((await screen.findByRole("alert")).textContent).toBe(t.applyFailed);
    expect(screen.queryByText(t.currentBadge)).toBeNull();
    fireEvent.click(apply);
    expect(await screen.findByText(t.currentBadge)).toBeTruthy();
  });

  it("retains focus and ignores repeat presses while saving and after a preset is applied", async () => {
    let finish!: (result: { data: { channel_id: string }; error: null }) => void;
    readBack.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const t = dictionaries.en.studio;
    render(<I18nProvider locale="en"><PresetGallery canEdit channelId="science" currentStyle="" agentConfig={{}} /></I18nProvider>);
    const apply = screen.getAllByRole("button", { name: t.applyBtn })[0];
    apply.focus();
    act(() => { apply.click(); apply.click(); });
    expect(document.activeElement).toBe(apply);
    expect(apply.hasAttribute("disabled")).toBe(false);
    expect(apply.getAttribute("aria-busy")).toBe("true");
    expect(apply.getAttribute("aria-disabled")).toBe("true");
    await act(async () => { finish({ data: { channel_id: "science" }, error: null }); });
    expect(apply.textContent).toBe(t.applied);
    expect(apply.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(apply);
    fireEvent.click(apply);
    expect(readBack).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("offers the applicable Memory action with and without saved styles (can edit = %s)", (canEdit) => {
    const t = dictionaries.en.brainDash.memory;
    const facts = coerceFacts({ org_id: "science" })!;
    const dashboard = (characters: number) => (
      <I18nProvider locale="en"><BrainDashboard
        read={{ state: "ok", facts: { ...facts, memory: { characters, styleKits: 0, brandDomains: 0 } } }}
        channel={{ state: "no_channel" }} renderedAt="2026-12-03T12:00:00Z" canRefresh={canEdit} activeProject={null} researchHref={null} videoHrefs={{}}
      /></I18nProvider>
    );
    const page = render(dashboard(0));
    const memory = () => within(screen.getByText(t.title, { selector: "h2" }).closest("section")!);
    expect(memory().getByRole("link", { name: canEdit ? t.save : t.view }).getAttribute("href")).toMatch(/\/studio\/look$/);
    expect(memory().getByText(canEdit ? t.empty : t.emptyReadOnly)).toBeTruthy();
    page.rerender(dashboard(1));
    expect(memory().getByRole("link", { name: canEdit ? t.manage : t.view })).toBeTruthy();
  });
});
