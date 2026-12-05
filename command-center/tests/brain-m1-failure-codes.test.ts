import { describe, expect, it, vi } from "vitest";

/**
 * Brain M1 (migration 0275): each vendor answer read by its REMEDY (rule 6), and each code worded for a customer by its remedy class.
 * What breaks if these move: an outage told "check the account" (or a dead account told "try in a minute"); a 504 read as an outage
 * rather than a deadline; a code the database's CHECK does not know (its label is then refused and lost); a customer told about "your
 * key", the provider or the model; "this message wasn't counted" said without the database's word.
 *
 * The Google bodies are the documented ones (aistudio.google.com/docs/api-errors): status and its canonical name.
 */

vi.mock("server-only", () => ({}));
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { callChatModel, CHAT_MODELS } from "@/lib/server/brain/llm";
import { FAILURE_CODES, failureClass, failureWords, RESEARCH_REASONS } from "@/lib/brain/failure";
import { failureCode } from "@/lib/server/brain/call-failure";
import { dictionaries } from "@/lib/i18n";

const KEY = "lab-test-secret-value-1234567890";
const reply = (status: number, body: unknown) =>
  vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;
const google = (status: number, name: string, message: string, details: unknown[] = []) =>
  callChatModel("gemini-3.6-flash", "s", "u", { fetchImpl: reply(status, { error: { code: status, status: name, message, details } }), keys: { gemini: KEY } });
const other = (status: number, body: unknown = { error: { message: "x" } }) =>
  callChatModel("openai-gpt-6-luna", "s", "u", { fetchImpl: reply(status, body), keys: { openai: KEY } });

describe("Google's documented errors, by remedy", () => {
  it.each([
    [400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.", [{ reason: "API_KEY_INVALID" }], "vendor_auth"],
    [402, "FAILED_PRECONDITION", "Payment required.", [], "vendor_quota"],
    [429, "RESOURCE_EXHAUSTED", "You exceeded your current quota, please check your plan and billing details.", [], "vendor_rate_limited"],
    [500, "INTERNAL", "An internal error has occurred.", [], "vendor_unavailable"],
    [503, "UNAVAILABLE", "The service may be temporarily overloaded or down.", [], "vendor_unavailable"],
    [504, "DEADLINE_EXCEEDED", "The service is unable to finish processing within the deadline.", [], "timeout"],
    [404, "NOT_FOUND", "The requested resource wasn't found.", [], "model_not_found"],
    [403, "PERMISSION_DENIED", "Your project has been denied access. Please contact support.", [], "vendor_auth"],
  ] as const)("%i %s → %s", async (status, name, message, details, want) => {
    const r = await google(status, name, message, [...details]);
    expect(r).toMatchObject({ ok: false, error: want });
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it("an unknown 4xx stays vendor_error: never advertised as clearing in a minute", async () => {
    expect(await google(400, "INVALID_ARGUMENT", "Request contains an invalid argument.")).toMatchObject({ error: "vendor_error" });
    expect(failureClass("vendor_error")).toBe("unknown");
  });
});

describe("the other vendors: the same 5xx split", () => {
  it.each([[500, "vendor_unavailable"], [502, "vendor_unavailable"], [503, "vendor_unavailable"], [529, "vendor_unavailable"],
           [504, "timeout"], [401, "vendor_auth"], [403, "vendor_auth"], [402, "vendor_quota"], [429, "vendor_rate_limited"],
           [400, "vendor_error"], [418, "vendor_error"]] as const)("%i → %s", async (status, want) => {
    expect(await other(status)).toMatchObject({ ok: false, error: want });
  });
});

describe("the closed code set", () => {
  it("is migration 0275's CHECK, name for name", () => {
    const sql = readFileSync(join(__dirname, "..", "..", "supabase", "migrations", "0275_ai_chat_failure_forgiveness.sql"), "utf8");
    const check = /add constraint ai_chat_calls_error_code_check check \(([\s\S]*?)\)\);/.exec(sql)?.[1] ?? "";
    // The outcome the code is bound to (outcome = 'vendor_error') is itself one of the codes, so the set read back is exactly the codes.
    const inSql = [...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect([...new Set(inSql)].sort()).toEqual([...FAILURE_CODES].sort());
  });

  it("every failure a route finishes as vendor_error is stored under its own name; the other three take none", () => {
    for (const c of FAILURE_CODES) expect(failureCode(c)).toBe(c);
    for (const c of ["not_configured", "vendor_refused", "output_too_long"] as const) expect(failureCode(c)).toBeNull();
  });
});

describe("the panel's words for a failed turn", () => {
  const locales = ["en", "ru", "uz"] as const;

  it.each(locales)("%s: every class has words, and 'not charged' is added only on the database's word", (loc) => {
    const w = dictionaries[loc].aiChat.failed;
    for (const code of [...FAILURE_CODES, "interrupted", "invalid_output"]) {
      const charged = failureWords(w, code, false);
      expect(charged.text.endsWith(w.notCharged)).toBe(true);
      expect(failureWords(w, code, true).text).not.toContain(w.notCharged);
      expect(failureWords(w, code, null).text).not.toContain(w.notCharged);
      expect(failureWords(w, code, undefined).text).not.toContain(w.notCharged);
    }
  });

  it("transient and timeout offer a Retry; our side's account or setup offers none; interrupted and unknown do", () => {
    const w = dictionaries.en.aiChat.failed;
    expect(failureWords(w, "vendor_unavailable", false)).toMatchObject({ cls: "transient", retry: true, text: `${w.transient} ${w.notCharged}` });
    expect(failureWords(w, "vendor_rate_limited", null)).toMatchObject({ cls: "transient", retry: true, text: w.transient });
    expect(failureWords(w, "timeout", false)).toMatchObject({ cls: "timeout", retry: true });
    for (const c of ["vendor_auth", "vendor_quota", "model_not_found", "vendor_region", "fake_vendor_unflagged"]) {
      expect(failureWords(w, c, false)).toMatchObject({ cls: "operator", retry: false });
    }
    expect(failureWords(w, "interrupted", false)).toMatchObject({ cls: "interrupted", retry: true, text: `${w.interrupted} ${w.notCharged}` });
    expect(failureWords(w, "vendor_error", null)).toMatchObject({ cls: "unknown", retry: true, text: w.unknown });
    expect(failureWords(w, undefined, null)).toMatchObject({ cls: "unknown", retry: true });
  });

  it.each(locales)("%s: never 'your key', never a provider or a model by name", (loc) => {
    const text = JSON.stringify(dictionaries[loc].aiChat.failed);
    expect(text).not.toMatch(/your key|ваш ключ|kalitingiz/i);
    for (const [id, wire] of Object.entries(CHAT_MODELS)) {
      expect(text).not.toContain(id);
      expect(text).not.toContain(wire.vendorModel);
      expect(text.toLowerCase()).not.toContain(wire.provider);
    }
  });

  it("ru and uz have every key en has; uz writes its okina and apostrophe as U+02BB and U+02BC, never ASCII", () => {
    const keys = Object.keys(dictionaries.en.aiChat.failed).sort();
    expect(Object.keys(dictionaries.ru.aiChat.failed).sort()).toEqual(keys);
    expect(Object.keys(dictionaries.uz.aiChat.failed).sort()).toEqual(keys);
    for (const v of Object.values(dictionaries.uz.aiChat.failed)) expect(v).not.toMatch(/[o g]'|‘|’/);
  });

  it("research reasons the history route passes are the codes, interrupted and the call outcomes, nothing else", () => {
    for (const c of FAILURE_CODES) expect(RESEARCH_REASONS.has(c)).toBe(true);
    expect(RESEARCH_REASONS.has("interrupted")).toBe(true);
    expect(RESEARCH_REASONS.has("pending")).toBe(false);
    expect(RESEARCH_REASONS.has("Error: connect ECONNREFUSED")).toBe(false);
  });
});

describe("chat_model_failing: the person's ceiling on failed calls (Lens L-M2, fix round)", () => {
  it("the refusal's detail reaches the panel as numbers and a UTC time, and a detail it cannot read gives nulls, never 0", async () => {
    const { dbRefusal } = await import("@/lib/server/brain/session");
    const ok = dbRefusal({ message: "chat_model_failing", code: "NS503", details: "failed=4 in_flight=1 limit=5 until=2026-12-05T18:02:03Z" })!;
    expect(ok.status).toBe(503);
    expect(await ok.json()).toEqual({ error: "chat_model_failing", failed: 4, in_flight: 1, limit: 5, until: "2026-12-05T18:02:03Z" });
    // The file's own detail, as 0275 writes it, is what this parses: the two must not drift.
    const sql = readFileSync(join(__dirname, "..", "..", "supabase", "migrations", "0275_ai_chat_failure_forgiveness.sql"), "utf8");
    expect(sql.match(/'failed=%s in_flight=%s limit=%s until=%s'/g)?.length).toBe(3);
    for (const details of ["failed=4 limit=5", "", "failed=x in_flight=1 limit=5 until="]) {
      const bad = await dbRefusal({ message: "chat_model_failing", code: "NS503", details })!.json();
      expect(bad).toEqual({ error: "chat_model_failing", failed: null, in_flight: null, limit: null, until: null });
    }
  });

  it.each(["en", "ru", "uz"] as const)("%s: says until when, and never claims the failures were ours or that none used a turn", (loc) => {
    const w = dictionaries[loc].aiChat.failed;
    expect(w.model_failing_until).toContain("{time}");
    for (const text of [w.model_failing, w.model_failing_until, w.operator]) {
      expect(text).not.toMatch(/used a turn|не израсходовал|sarflamadi/i);
    }
    for (const text of [w.model_failing, w.model_failing_until]) {
      expect(text).not.toMatch(/on our side|по нашей вине|на нашей стороне|bizning tomonimizda/i);
    }
  });

  it("a refused first send is worded as the turn route's content_refused, with no Retry; charged says nothing about turns", () => {
    const en = dictionaries.en.aiChat;
    const w = { ...en.failed, refused: en.errors.content_refused };
    for (const r of ["vendor_refused", "refused"]) {
      expect(failureWords(w, r, true)).toEqual({ cls: "refused", retry: false, text: en.errors.content_refused });
      expect(failureClass(r)).toBe("refused");
    }
    expect(failureWords(w, "vendor_unavailable", true).text).toBe(w.transient);
  });
});
