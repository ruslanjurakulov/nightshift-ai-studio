// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioAiDock } from "@/components/brain/StudioAiDock";
import { NightshiftAiPanel } from "@/components/brain/NightshiftAiPanel";
import { reopenCollapsedStudioAi } from "@/lib/brain/dock-nav";
import { dictionaries, type Locale } from "@/lib/i18n";
import { I18nProvider } from "@/lib/i18n/context";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

const session = "5cbf46a3-c85b-4e74-89b7-6adc49fbb2fd";
const scope = "creator:workspace";
const status = { plan: { used: 0, limit: 10, trial_left: null, max_input_chars: 2000 }, canEdit: true, canRun: true, model: "available", session: null };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { resolve, promise };
};

function installFetch() {
  const reply = deferred();
  const turn = vi.fn(async () => {
    await reply.promise;
    return { session: { id: session }, reply: "Your storyboard is ready", step: "asking", card: null, scenarios: [] };
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    let body: unknown = status;
    if (url.startsWith("/api/brain/history")) body = { sessions: [], next_before: null };
    if (url.startsWith("/api/brain/turn")) body = await turn();
    return { ok: true, status: 200, json: async () => body };
  }));
  return { reply, turn };
}

function studio(entry: string | null = null, workspace = scope, locale: Locale = "en") {
  return (
    <I18nProvider locale={locale}>
      <StudioAiDock key={workspace} scope={workspace} entry={entry}
        panel={<NightshiftAiPanel channelId="channel" channelSlug="chronos"
          initialSession={entry && entry !== "new" ? entry : null} fresh={entry === "new"} />}>
        <input aria-label="Canvas project" />
      </StudioAiDock>
    </I18nProvider>
  );
}

beforeEach(() => {
  sessionStorage.clear();
  history.replaceState(null, "", "/chronos/studio");
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the Studio AI dock", () => {
  async function readyDraft(label: string) {
    return waitFor(() => {
      const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: label });
      expect(box.disabled).toBe(false);
      return box;
    });
  }

  it.each(["en", "ru", "uz"] as const)("preserves a chat draft, canvas and keyboard focus in %s", async (locale) => {
    installFetch();
    render(studio(null, scope, locale));
    const labels = dictionaries[locale].aiChat.shell;
    const draft = await readyDraft(labels.label);
    const canvas = screen.getByRole("textbox", { name: "Canvas project" });
    fireEvent.change(draft, { target: { value: "Draft idea" } });
    const close = screen.getByRole("button", { name: labels.collapse });
    close.focus();
    fireEvent.click(close);
    expect(screen.queryByRole("textbox", { name: labels.label })).toBeNull();
    const reopen = screen.getByRole("button", { name: labels.expand });
    expect(document.activeElement).toBe(reopen);
    expect(reopen.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("textbox", { name: "Canvas project" })).toBe(canvas);
    fireEvent.click(reopen);
    expect(screen.getByRole("textbox", { name: labels.label })).toBe(draft);
    expect(draft.value).toBe("Draft idea");
    expect(document.activeElement).toBe(close);
  });

  it.each([null, "new"])("keeps an in-flight first turn hidden when its session id arrives from entry %s", async (entry) => {
    const { reply, turn } = installFetch();
    if (entry) history.replaceState(null, "", "/chronos/studio?ai=new");
    const view = render(studio(entry));
    const draft = await readyDraft(dictionaries.en.aiChat.shell.label);
    fireEvent.change(draft, { target: { value: "Plan a film" } });
    fireEvent.keyDown(draft, { key: "Enter" });
    await waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Collapse Nightshift AI" }));
    await act(async () => { reply.resolve(); });
    await waitFor(() => expect(new URL(location.href).searchParams.get("brain")).toBe(session));
    expect(new URL(location.href).searchParams.has("ai")).toBe(false);
    view.rerender(studio(session));
    const restore = screen.getByRole("button", { name: "Expand Nightshift AI" });
    expect(document.activeElement).toBe(restore);
    const preventDefault = vi.fn();
    act(() => reopenCollapsedStudioAi({ preventDefault }));
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Your storyboard is ready")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: dictionaries.en.aiChat.shell.label })).toBe(draft);
    expect(new URL(location.href).searchParams.get("brain")).toBe(session);
    expect(turn).toHaveBeenCalledTimes(1);
  });

  it("remembers collapse for the account and workspace, while an explicit AI entry opens its panel", async () => {
    installFetch();
    const first = render(studio());
    fireEvent.click(screen.getByRole("button", { name: "Collapse Nightshift AI" }));
    first.unmount();
    const next = render(studio());
    await screen.findByRole("button", { name: "Expand Nightshift AI" });
    next.rerender(studio(null, "creator:different-workspace"));
    expect(screen.getByRole("button", { name: "Collapse Nightshift AI" })).toBeTruthy();
    next.rerender(studio("new"));
    expect(screen.getByRole("button", { name: "Collapse Nightshift AI" })).toBeTruthy();
    const preventDefault = vi.fn();
    reopenCollapsedStudioAi({ preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
