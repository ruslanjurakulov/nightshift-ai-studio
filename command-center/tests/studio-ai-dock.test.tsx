// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioAiDock } from "@/components/brain/StudioAiDock";
import { NightshiftAiPanel } from "@/components/brain/NightshiftAiPanel";
import { revealHiddenStudioAi } from "@/lib/brain/dock-nav";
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

  it("resizes with the keyboard, remembers the width on reopen and isolates workspace preferences", async () => {
    installFetch();
    const view = render(studio());
    const label = dictionaries.en.aiChat.shell.resize;
    const divider = screen.getByRole("separator", { name: label });
    fireEvent.keyDown(divider, { key: "ArrowRight" });
    expect(divider.getAttribute("aria-valuenow")).toBe("376");
    expect(divider.parentElement?.style.getPropertyValue("--studio-ai-width")).toBe("376px");
    fireEvent.keyDown(divider, { key: "End" });
    fireEvent.click(screen.getByRole("button", { name: dictionaries.en.aiChat.shell.collapse }));
    fireEvent.click(screen.getByRole("button", { name: dictionaries.en.aiChat.shell.expand }));
    expect(screen.getByRole("separator").getAttribute("aria-valuenow")).toBe("520");
    view.rerender(studio(null, "another-workspace"));
    const other = screen.getByRole("separator");
    expect(other.getAttribute("aria-valuenow")).toBe("360");
    fireEvent.keyDown(other, { key: "Home" });
    expect(other.getAttribute("aria-valuenow")).toBe("280");
    fireEvent.doubleClick(other);
    expect(other.getAttribute("aria-valuenow")).toBe("360");
    await readyDraft(dictionaries.en.aiChat.shell.label);
  });

  it.each(["en", "ru", "uz"] as const)("fills an editable brief in %s without submitting it", async (locale) => {
    const { turn } = installFetch();
    render(studio(null, scope, locale));
    const { aiChat, home } = dictionaries[locale];
    const draft = await readyDraft(aiChat.shell.label);
    const product = { title: aiChat.shell.productDemo, starter: aiChat.shell.productBrief };
    for (const item of [product, home.formats.explainer, home.formats.story]) {
      fireEvent.click(screen.getByRole("button", { name: item.title }));
      expect(draft.value).toBe(item.starter);
      expect(document.activeElement).toBe(draft);
      expect(draft.value.slice(draft.selectionStart, draft.selectionEnd)).toMatch(/^\[[^\]]+\]$/);
      expect(screen.queryByRole("group", { name: aiChat.shell.starters })).toBeNull();
      fireEvent.change(draft, { target: { value: "" } });
    }
    fireEvent.change(draft, { target: { value: "My own brief" } });
    expect(screen.queryByRole("button", { name: aiChat.shell.productDemo })).toBeNull();
    expect(turn).not.toHaveBeenCalled();
  });

  it.each([null, "new"])("keeps an in-flight first turn hidden when its session id arrives from entry %s", async (entry) => {
    const { reply, turn } = installFetch();
    if (entry) history.replaceState(null, "", "/chronos/studio?ai=new");
    const view = render(studio(entry));
    const draft = await readyDraft(dictionaries.en.aiChat.shell.label);
    fireEvent.change(draft, { target: { value: "Plan a film" } });
    fireEvent.keyDown(draft, { key: "Enter" });
    await waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
    fireEvent.change(draft, { target: { value: "Keep the opening shot short" } });
    fireEvent.click(screen.getByRole("button", { name: "Collapse Nightshift AI" }));
    await act(async () => { reply.resolve(); });
    await waitFor(() => expect(new URL(location.href).searchParams.get("brain")).toBe(session));
    expect(new URL(location.href).searchParams.has("ai")).toBe(false);
    view.rerender(studio(session));
    const restore = screen.getByRole("button", { name: "Expand Nightshift AI" });
    expect(document.activeElement).toBe(restore);
    const preventDefault = vi.fn();
    act(() => revealHiddenStudioAi({ preventDefault }));
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Your storyboard is ready")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: dictionaries.en.aiChat.shell.label })).toBe(draft);
    expect(draft.value).toBe("Keep the opening shot short");
    expect(new URL(location.href).searchParams.get("brain")).toBe(session);
    expect(turn).toHaveBeenCalledTimes(1);
  });

  it("keeps the draft editable while the session restores and sends it only to the restored conversation", async () => {
    const historyReply = deferred();
    const turn = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/brain/turn") {
        turn(JSON.parse(String(init?.body)));
        return Response.json({ session: { id: session }, reply: "Continued" });
      }
      if (url.includes("session=")) {
        await historyReply.promise;
        return Response.json({ session: { step: "asking" }, messages: [{ id: 1, role: "assistant", content: "Earlier brief" }] });
      }
      return Response.json(url.startsWith("/api/brain/history") ? { sessions: [] } : status);
    }));
    render(studio(session));
    const c = dictionaries.en.aiChat;
    const draft = await readyDraft(c.shell.label);
    fireEvent.change(draft, { target: { value: "More close-ups" } });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: c.send }).disabled).toBe(true);
    for (const button of screen.getAllByRole<HTMLButtonElement>("button", { name: c.shell.newChat })) {
      expect(button.disabled).toBe(true);
    }
    fireEvent.keyDown(draft, { key: "Enter" });
    fireEvent.submit(draft.closest("form")!);
    expect(turn).not.toHaveBeenCalled();
    await act(async () => { historyReply.resolve(); });
    expect(screen.getByText("Earlier brief")).toBeTruthy();
    expect(draft.value).toBe("More close-ups");
    fireEvent.click(screen.getByRole("button", { name: c.send }));
    await screen.findByText("Continued");
    expect(turn.mock.calls).toEqual([[expect.objectContaining({ action: "turn", session, text: "More close-ups" })]]);
  });

  it("ignores a late history response after the URL switches to another conversation", async () => {
    const historyReply = deferred();
    const next = "5cbf46a3-c85b-4e74-89b7-6adc49fbb2fe";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const selected = new URL(url, "https://example.test").searchParams.get("session");
      if (selected) {
        if (selected === session) await historyReply.promise;
        return Response.json({ session: { step: "asking" }, messages: [{ id: 1, role: "assistant", content: selected }] });
      }
      return Response.json(url.startsWith("/api/brain/history") ? { sessions: [] } : status);
    }));
    const view = render(studio(session));
    await readyDraft(dictionaries.en.aiChat.shell.label);
    view.rerender(studio(next));
    await screen.findByText(next);
    await act(async () => { historyReply.resolve(); });
    expect(screen.queryByText(session)).toBeNull();
    expect(screen.getByText(next)).toBeTruthy();
  });

  it("starts a new conversation when the explicit New AI URL replaces an open conversation", async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/turn")) {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ session: { id: "5cbf46a3-c85b-4e74-89b7-6adc49fbb2fe" }, reply: "New plan" });
      }
      if (url.includes("session=")) return Response.json({ session: { step: "asking" }, messages: [{ id: 1, role: "assistant", content: "Previous topic" }] });
      return Response.json(url.startsWith("/api/brain/history") ? { sessions: [] } : { ...status, session: { id: session } });
    }));
    const view = render(studio(session));
    await screen.findByText("Previous topic");
    history.replaceState(null, "", "/chronos/studio?ai=new");
    view.rerender(studio("new"));
    const draft = await readyDraft(dictionaries.en.aiChat.shell.label);
    fireEvent.change(draft, { target: { value: "A new topic" } });
    fireEvent.keyDown(draft, { key: "Enter" });
    await screen.findByText("New plan");
    expect(sent).toEqual([expect.objectContaining({ action: "start", prompt: "A new topic" })]);
    expect(screen.queryByText("Previous topic")).toBeNull();
  });

  it("ignores a first turn that finishes after navigation to an explicit new chat", async () => {
    const { reply, turn } = installFetch();
    const view = render(studio());
    const draft = await readyDraft(dictionaries.en.aiChat.shell.label);
    fireEvent.change(draft, { target: { value: "First topic" } });
    fireEvent.keyDown(draft, { key: "Enter" });
    await waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
    history.replaceState(null, "", "/chronos/studio?ai=new");
    view.rerender(studio("new"));
    await readyDraft(dictionaries.en.aiChat.shell.label);
    await act(async () => { reply.resolve(); });
    expect(screen.queryByText("Your storyboard is ready")).toBeNull();
    expect(new URL(location.href).searchParams.get("ai")).toBe("new");
    expect(new URL(location.href).searchParams.has("brain")).toBe(false);
  });

  it.each(["retry", "new chat"] as const)("protects the draft after a failed destination until the user chooses %s", async (recovery) => {
    const next = "5cbf46a3-c85b-4e74-89b7-6adc49fbb2fe";
    const sent: Record<string, unknown>[] = [];
    let failed = true;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/turn")) {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json({ session: { id: next }, reply: "Continued new brief" });
      }
      const selected = new URL(url, "https://example.test").searchParams.get("session");
      if (selected) {
        if (selected === next && failed) return Response.json({ error: "unavailable" }, { status: 503 });
        return Response.json({ session: { step: "asking" }, messages: [{ id: 1, role: "assistant", content: selected }] });
      }
      return Response.json(url.startsWith("/api/brain/history") ? { sessions: [] } : status);
    }));
    const c = dictionaries.en.aiChat;
    const view = render(studio(session));
    await screen.findByText(session);
    history.replaceState(null, "", `/chronos/studio?brain=${next}`);
    view.rerender(studio(next));
    const retry = await screen.findByRole("button", { name: c.retry });
    const draft = await readyDraft(c.shell.label);
    fireEvent.change(draft, { target: { value: "A change for the second film" } });
    fireEvent.keyDown(draft, { key: "Enter" });
    expect(sent).toHaveLength(0);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: c.send }).disabled).toBe(true);
    expect(screen.queryByText(session)).toBeNull();
    if (recovery === "retry") {
      failed = false;
      fireEvent.click(retry);
      await screen.findByText(next);
    } else {
      const header = screen.getByRole("heading", { name: c.title }).closest("header")!;
      fireEvent.click(within(header).getByRole("button", { name: c.shell.newChat }));
    }
    expect(draft.value).toBe("A change for the second film");
    fireEvent.click(screen.getByRole("button", { name: c.send }));
    await screen.findByText("Continued new brief");
    expect(sent).toEqual([expect.objectContaining(recovery === "retry"
      ? { action: "turn", session: next } : { action: "start", prompt: "A change for the second film" })]);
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
    revealHiddenStudioAi({ preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
