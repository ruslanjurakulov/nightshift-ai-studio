// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatHistoryFrame, type ChatHistoryEditLabels, type ChatHistoryLabels, type ChatHistorySource } from "@/components/chat/ChatHistory";

/**
 * The shared history frame (components/chat/ChatHistory.tsx): where a pick's refusal is said. What breaks if these fail: the Studio's
 * Nightshift AI (a drawer that closes on a pick) says "busy", "gone" or "could not open" inside the closed drawer, where nobody reads
 * it; or the owner console, which passes no `onPickMessage`, loses the notice it has always shown in the frame.
 */

const labels: ChatHistoryLabels & ChatHistoryEditLabels = {
  heading: "Chats", newChat: "New", loading: "Loading", empty: "Nothing yet", error: "Could not load", retry: "Try again", more: "More",
  gone: "That chat is gone", untitled: "Untitled", open: "Open chats", close: "Close", collapse: "Collapse", expand: "Expand",
  justNow: "now", minutesAgo: "{n} min", hoursAgo: "{n} h", yesterday: "yesterday", daysAgo: "{n} d",
  months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  options: "Actions for {title}", rename: "Rename", renameLabel: "Chat title", save: "Save", cancel: "Cancel",
  delete: "Delete", confirmDelete: "Delete chat?", confirmDeleteBody: "Delete {title}?",
};
const source: ChatHistorySource = {
  list: async () => ({ ok: true, value: { items: [{ id: "s1", title: "First chat", updatedAt: new Date().toISOString() }], nextBefore: null } }),
};

afterEach(() => cleanup());

function mount(onSelect: () => Promise<{ ok: false; message: string; gone?: boolean }>, onPickMessage?: (m: string) => void) {
  return render(
    <ChatHistoryFrame labels={labels} source={source} storageKey="test.history" activeId={null} busy={false} reloadKey={0}
      onSelect={onSelect} onNewChat={() => undefined} onRemoved={() => undefined} renderChat={(lead) => <div data-testid="chat">{lead}</div>}
      onPickMessage={onPickMessage} />,
  );
}

describe("a pick's refusal", () => {
  it("goes to the caller when it takes it (the Studio panel), and is not left inside the frame", async () => {
    const said = vi.fn();
    mount(async () => ({ ok: false, message: "An answer is on its way" }), said);
    const item = await screen.findByRole("button", { name: /First chat/ });
    await act(async () => fireEvent.click(item));
    expect(said).toHaveBeenCalledWith("An answer is on its way");
    expect(screen.queryByText("An answer is on its way")).toBeNull();
  });

  it("a gone chat is taken off the list and said to the caller in the frame's own words", async () => {
    const said = vi.fn();
    mount(async () => ({ ok: false, message: "x", gone: true }), said);
    const item = await screen.findByRole("button", { name: /First chat/ });
    await act(async () => fireEvent.click(item));
    expect(said).toHaveBeenCalledWith("That chat is gone");
    expect(screen.queryByRole("button", { name: /First chat/ })).toBeNull();
  });

  it("without onPickMessage (the owner console) the notice stays in the frame, as it always has", async () => {
    mount(async () => ({ ok: false, message: "Could not open that chat" }));
    const item = await screen.findByRole("button", { name: /First chat/ });
    await act(async () => fireEvent.click(item));
    expect(await screen.findByText("Could not open that chat")).toBeTruthy();
  });
});

async function mountOwner(sourceOverrides: Partial<ChatHistorySource> = {}) {
  const edits: ChatHistorySource = {
    list: async () => ({ ok: true, value: { items: ["First chat", "Second chat"].map((title, index) => ({
      id: `s${index + 1}`, title, updatedAt: new Date().toISOString(),
    })), nextBefore: null } }),
    rename: async () => ({ ok: true, value: null }),
    remove: async () => ({ ok: true, value: null }),
    ...sourceOverrides,
  };
  render(
    <ChatHistoryFrame labels={labels} source={edits} storageKey="test.owner.history" activeId={null} busy={false} reloadKey={0}
      onSelect={async () => ({ ok: true, value: null })} onNewChat={() => undefined} onRemoved={() => undefined}
      renderChat={(lead) => <div>{lead}</div>} />,
  );
  return screen.findByRole("button", { name: "Actions for First chat" });
}

describe("editable history actions", () => {
  it("opens from arrow keys and closes the menu before closing the history drawer", async () => {
    const trigger = await mountOwner();
    fireEvent.click(screen.getByRole("button", { name: labels.open }));
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    const menu = screen.getByRole("menu");
    const [rename, remove] = within(menu).getAllByRole("menuitem");
    expect(document.activeElement).toBe(remove);
    fireEvent.keyDown(remove, { key: "Home" });
    expect(document.activeElement).toBe(rename);
    fireEvent.keyDown(rename, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog", { name: labels.heading })).toBeTruthy();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: labels.heading })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: labels.open }));
  });

  it("returns to the same chat after cancelling rename or a failed save", async () => {
    const rename = vi.fn(async () => ({ ok: false as const, message: "Could not rename" }));
    const trigger = await mountOwner({ rename });
    const openEditor = () => {
      fireEvent.click(screen.getByRole("button", { name: "Actions for First chat" }));
      fireEvent.click(screen.getByRole("menuitem", { name: labels.rename }));
      return screen.getByRole("textbox", { name: labels.renameLabel });
    };
    trigger.focus();
    const field = openEditor();
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Actions for First chat" }));
    expect(rename).not.toHaveBeenCalled();
    fireEvent.change(openEditor(), { target: { value: "Improved title" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: labels.save })));
    expect(rename).toHaveBeenCalledExactlyOnceWith("s1", "Improved title");
    expect(screen.getByRole("alert").textContent).toBe("Could not rename");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Actions for First chat" }));
  });

  it("focuses cancel first and returns to a surviving chat after a deletion", async () => {
    const remove = vi.fn(async () => ({ ok: true as const, value: null }));
    const trigger = await mountOwner({ remove });
    const openConfirm = () => {
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole("menuitem", { name: labels.delete }));
      return within(screen.getByRole("group", { name: labels.confirmDelete }));
    };
    const cancel = openConfirm().getByRole("button", { name: labels.cancel });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
    expect(remove).not.toHaveBeenCalled();
    const confirm = openConfirm().getByRole("button", { name: labels.delete });
    await act(async () => fireEvent.click(confirm));
    expect(remove).toHaveBeenCalledExactlyOnceWith("s1");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Actions for Second chat" }));
  });
});
