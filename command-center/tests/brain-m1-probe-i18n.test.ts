import { describe, expect, it } from "vitest";

/**
 * Probe on Brain M1 (migration 0275): the copy M1 added or changed, in en, ru and uz. What would break, and which test says so:
 *  - a key present in one language and not another (the panel would show nothing, or English, for that state);
 *  - a {placeholder} in one language that another lacks;
 *  - an Uzbek okina or tutuq belgisi typed as ASCII ' or ‘ (or ’) instead of U+02BB / U+02BC: the house rule, and the difference
 *    between a word and a quoted fragment to a screen reader. Forge's own check looked only after o, g and a space; ma'lumot or
 *    e'lon would have passed it;
 *  - an ʻ (U+02BB) used where the tutuq belgisi ʼ (U+02BC) belongs, or the other way: oʻ / gʻ take U+02BB, every other place U+02BC;
 *  - a customer string that names a key, a model or a provider (the failed-answer words are a customer's).
 */
import { aiChatEn } from "@/lib/i18n/ai-chat/en";
import { aiChatRu } from "@/lib/i18n/ai-chat/ru";
import { aiChatUz } from "@/lib/i18n/ai-chat/uz";
import { ownerAssistantEn } from "@/lib/i18n/owner-console/assistant-en";
import { ownerAssistantRu } from "@/lib/i18n/owner-console/assistant-ru";
import { ownerAssistantUz } from "@/lib/i18n/owner-console/assistant-uz";

type Tree = { [k: string]: unknown };
function leaves(t: unknown, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof t === "string") out.set(prefix, t);
  else if (Array.isArray(t)) t.forEach((v, i) => leaves(v, `${prefix}[${i}]`).forEach((s, k) => out.set(k, s)));
  else if (t && typeof t === "object") for (const [k, v] of Object.entries(t as Tree)) leaves(v, prefix ? `${prefix}.${k}` : k).forEach((s, p) => out.set(p, s));
  return out;
}
const placeholders = (s: string) => [...s.matchAll(/\{[a-zA-Z_]+\}/g)].map((m) => m[0]).sort();

const SETS = [
  ["aiChat", aiChatEn, aiChatRu, aiChatUz],
  ["ownerAssistant", ownerAssistantEn, ownerAssistantRu, ownerAssistantUz],
] as const;

describe.each(SETS)("%s: en, ru and uz", (_name, en, ru, uz) => {
  const E = leaves(en), R = leaves(ru), U = leaves(uz);

  it("have the same keys, at every depth", () => {
    expect([...R.keys()].sort()).toEqual([...E.keys()].sort());
    expect([...U.keys()].sort()).toEqual([...E.keys()].sort());
  });

  it("have the same placeholders in every string", () => {
    for (const [k, v] of E) {
      expect(placeholders(R.get(k) ?? ""), `ru ${k}`).toEqual(placeholders(v));
      expect(placeholders(U.get(k) ?? ""), `uz ${k}`).toEqual(placeholders(v));
    }
  });

  it("have no empty string", () => {
    for (const m of [E, R, U]) for (const [k, v] of m) expect(v.trim(), k).not.toBe("");
  });
});

/** The strings M1 added or changed: the failed-answer block, and the owner's model_failed reasons. */
const M1_UZ: [string, string][] = [
  ...Object.entries(aiChatUz.failed).map(([k, v]) => [`aiChat.failed.${k}`, v] as [string, string]),
  ...Object.entries(ownerAssistantUz.errors.model_failed).map(([k, v]) => [`ownerAssistant.errors.model_failed.${k}`, String(v)] as [string, string]),
];

describe("Uzbek apostrophes in M1's strings", () => {
  it.each(M1_UZ)("%s: no ASCII ', no ‘ or ’", (_k, v) => {
    expect(v).not.toMatch(/['‘’`´]/);
  });

  it.each(M1_UZ)("%s: oʻ and gʻ take U+02BB, every other apostrophe U+02BC", (_k, v) => {
    for (const m of v.matchAll(/([\s\S])([ʻʼ])/g)) {
      const okina = /[oOgG]/.test(m[1]);
      expect(m[2], `${m[1]}${m[2]} in ${JSON.stringify(v)}`).toBe(okina ? "ʻ" : "ʼ");
    }
  });

  it("the whole of the Uzbek Nightshift AI and owner-assistant copy has no ASCII apostrophe inside a word", () => {
    for (const m of [leaves(aiChatUz), leaves(ownerAssistantUz)]) {
      for (const [k, v] of m) expect(v, k).not.toMatch(/\p{L}['‘’]\p{L}/u);
    }
  });
});

describe("the failed-answer words are a customer's", () => {
  it.each([["en", aiChatEn], ["ru", aiChatRu], ["uz", aiChatUz]] as const)("%s: no key, no model, no provider, no code", (_l, d) => {
    const text = Object.values(d.failed).join(" ");
    expect(text).not.toMatch(/\b(api[ -]?key|key|ключ|kalit)\b/i);
    expect(text).not.toMatch(/anthropic|openai|google|gemini|claude|gpt|sonnet|opus|haiku|flash/i);
    expect(text).not.toMatch(/[a-z]+_[a-z_]+/);
  });

  it.each([["en", aiChatEn], ["ru", aiChatRu], ["uz", aiChatUz]] as const)("%s: notCharged is one sentence that can follow any class", (_l, d) => {
    expect(d.failed.notCharged).toMatch(/^[^\s].*[.!]$/u);
    for (const k of ["transient", "timeout", "operator", "interrupted", "unknown"] as const) expect(d.failed[k]).toMatch(/[.!]$/);
  });
});
