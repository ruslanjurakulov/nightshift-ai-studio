// @vitest-environment jsdom
/**
 * Mono behind the login, the parts a browser shows that tests/ds-mono.test.tsx pins only as source text (Probe on S5).
 *
 * What would break without these:
 * - the filled nav glyph's mask id differing between the server's markup and the client's (a hydration mismatch: React throws
 *   the server's SVG away, and for one frame every current item draws as a solid blob or as nothing);
 * - two filled copies (the rail and the phone bar) sharing a mask id after hydration, so the hidden copy blanks the visible one;
 * - the chat's send key reachable by Tab while it is invisible (a keyboard user lands on nothing), or Enter no longer sending
 *   once the visible key was hidden;
 * - a straight-apostrophe "O'zbek" rendered by some screen while the switcher says "Oʻzbek" (the same language named two ways).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { NavGlyph } from "@/components/navigation/NavGlyph";
import { GLYPHS, NAV_GLYPH } from "@/components/navigation/navGlyphs";
import { ChatShell, type ChatLabels } from "@/components/chat/ChatShell";
import type { NavKey } from "@/lib/navigation";

afterEach(cleanup);

const root = process.cwd();

describe("the filled nav glyph survives server render and hydration", () => {
  // Every section whose filled weight needs a mask (a cut or a dot), twice: the rail's copy and the phone bar's.
  const masked = (Object.keys(NAV_GLYPH) as NavKey[]).filter((k) => {
    const g = GLYPHS[NAV_GLYPH[k]] as { cut?: string; dot?: string };
    return !!(g.cut || g.dot);
  });
  const Bars = () => (
    <div>
      <nav className="rail">{masked.map((k) => <NavGlyph key={k} name={k} variant="filled" />)}</nav>
      <nav className="bar" style={{ display: "none" }}>{masked.map((k) => <NavGlyph key={k} name={k} variant="filled" />)}</nav>
    </div>
  );

  it("has sections with a mask to test (else this proves nothing)", () => {
    expect(masked.length).toBeGreaterThan(2);
  });

  it("hydrates with no mismatch, keeps the server's markup, and every copy points at its own mask in its own svg", async () => {
    const html = renderToString(<Bars />);
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.appendChild(host);
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => errors.push(a));
    let r: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      r = hydrateRoot(host, <Bars />, { onRecoverableError: (e) => errors.push(e) });
    });
    spy.mockRestore();
    expect(errors, "hydration errors").toEqual([]);
    expect(host.innerHTML).toBe(html);

    const svgs = [...host.querySelectorAll("svg")];
    expect(svgs).toHaveLength(masked.length * 2);
    const ids = [...host.querySelectorAll("mask")].map((m) => m.id);
    expect(ids).toHaveLength(masked.length * 2);
    expect(new Set(ids).size, "mask ids unique in the document").toBe(ids.length);
    for (const svg of svgs) {
      const ref = svg.querySelector("[mask]")!.getAttribute("mask")!;
      const id = /^url\(#(.+)\)$/.exec(ref)![1];
      // getElementById: an id that is not a valid selector after useId's cleanup would still be found here, and must be in this svg.
      expect(svg.contains(document.getElementById(id)), `${svg.dataset.glyph} -> ${id}`).toBe(true);
    }
    act(() => r!.unmount());
    host.remove();
  });
});

describe("the chat's hidden send key", () => {
  const labels: ChatLabels = {
    title: "Nightshift AI", newChat: "New chat", greeting: "Hello", greetingSub: "What shall we make today?", label: "Message", placeholder: "", send: "Send",
    sending: "Sending", you: "You", ai: "AI", copy: "Copy", copied: "Copied", copyFailed: "Copy failed", good: "Good", bad: "Bad", keys: "Enter",
    counter: "{n}/{max}", disclaimer: "Nothing starts",
  };
  const base = { turns: [], pending: false, pendingQuestion: null, maxLength: 2000, counterFrom: 1800, inputId: "m-input", onNewChat: () => {} };

  it("is not a tab stop while empty (disabled), and whitespace alone does not make it one", () => {
    render(<ChatShell {...base} onSend={async () => true} labels={labels} />);
    const send = document.querySelector(".chat-send") as HTMLButtonElement;
    const box = document.getElementById("m-input") as HTMLTextAreaElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "   \n " } });
    expect(send.disabled).toBe(true);
    expect(send.hasAttribute("data-empty")).toBe(true);
  });

  it("Enter in the box sends exactly once with the text, though the key was hidden a moment before", async () => {
    const onSend = vi.fn(async () => true);
    render(<ChatShell {...base} onSend={onSend} labels={labels} />);
    const send = document.querySelector(".chat-send") as HTMLButtonElement;
    const box = document.getElementById("m-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "A film about salt" } });
    expect(send.disabled).toBe(false);
    expect(send.hasAttribute("data-empty")).toBe(false);
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("A film about salt");
    expect(box.value).toBe("");
    expect(send.hasAttribute("data-empty")).toBe(true);
  });

  it("Enter on an empty box sends nothing; Shift+Enter never sends", async () => {
    const onSend = vi.fn(async () => true);
    render(<ChatShell {...base} onSend={onSend} labels={labels} />);
    const box = document.getElementById("m-input") as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    fireEvent.change(box, { target: { value: "two lines" } });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    });
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("Uzbek is named Oʻzbek wherever a screen renders the name", () => {
  // Source that ships to a screen: components, app, lib (code, not comments: tts-language-code.ts lists typed variants on purpose).
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(tsx?|mjs)$/.test(f) && !/\.test\./.test(f)) files.push(p);
    }
  };
  for (const d of ["app", "components", "lib"]) walk(path.join(root, d));

  it("no rendered string or JSX text spells it with a straight, curly or modifier apostrophe", () => {
    const wrong = /O(?:'|&apos;|&#39;|’|‘|ʼ|`)zbek/;
    const hits: string[] = [];
    for (const f of files) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).replace(/^[ \t]*\/\/.*$/gm, "").replace(/[ \t]\/\/ .*$/gm, "");
      code.split("\n").forEach((line, i) => {
        // A matcher's character class or regex (tts-language-code.ts reads what people type) is input, not a rendered name.
        if (wrong.test(line) && !/RegExp|\/[^/]*\[[^\]]*'[^\]]*\][^/]*\//.test(line)) hits.push(`${path.relative(root, f)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
