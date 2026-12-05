import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dictionaries } from "@/lib/i18n";
import { CREATIVE_ERRORS, mapCreativeError } from "@/lib/creative/operations";
import { failedJobLimitText, parseFailedJobLimit } from "@/lib/creative/failed-job-limit";
import { mapWorkflowError } from "@/lib/workflows-operations";
import { WAIT_CODES, stepWaitCode, workflowErrorMessage } from "@/lib/workflows";
import { openApiSpec } from "@/lib/api/openapi";
import { STUDIO_REMEDIES } from "@/lib/api/mcp";
import { fromRpcResult, toWire } from "@/lib/api/http";

// The failed-job cap (migration 0280). What would break, and which test says so: the refusal read as "your plan's runs are
// busy" (the remedy would be wrong: upgrading changes nothing); a count or a time shown when the database's detail could not be
// read (CLAUDE.md rule 5: never a number for an unknown); the app and the database disagreeing on the detail's shape; a sentence
// missing in a language; a waiting workflow step shown as waiting for credits; the public API or MCP not naming the code.

const ROOT = join(__dirname, "..", "..");
const SQL = readFileSync(join(ROOT, "supabase/migrations/0280_failed_job_cap.sql"), "utf8");
const DETAIL = "failed=6 limit=5 retry_at=2026-11-15T18:42:07Z";

describe("the database's detail", () => {
  it("is read exactly as creative_failed_job_gate writes it", () => {
    // The format the gate writes, pinned against the migration itself.
    expect(SQL).toContain("format('failed=%s limit=%s retry_at=%s'");
    expect(SQL).toContain(`'YYYY-MM-DD"T"HH24:MI:SS"Z"'`);
    expect(parseFailedJobLimit(DETAIL)).toEqual({
      failed: 6,
      limit: 5,
      retryAt: "2026-11-15T18:42:07Z",
      date: "2026-11-15",
      time: "18:43",
    });
  });

  it.each([undefined, null, 5, "", "failed=5", "failed=x limit=5 retry_at=2026-11-15T18:42:07Z", "failed=5 limit=5 retry_at=tomorrow",
    "failed=5 limit=5 retry_at=2026-11-15T18:42:07+05:00", "active=1 limit=1"])("reads %j as unknown, never as a number", (d) => {
    expect(parseFailedJobLimit(d)).toBeNull();
  });
});

describe("the minute shown", () => {
  it("is rounded up, never before the window frees, and carries into the next day", () => {
    expect(parseFailedJobLimit("failed=5 limit=5 retry_at=2026-11-15T18:42:00Z")?.time).toBe("18:42");
    expect(parseFailedJobLimit("failed=5 limit=5 retry_at=2026-11-15T18:42:01Z")?.time).toBe("18:43");
    const late = parseFailedJobLimit("failed=5 limit=5 retry_at=2026-12-31T23:59:30Z");
    expect([late?.date, late?.time]).toEqual(["2027-01-01", "00:00"]);
    expect(late?.retryAt).toBe("2026-12-31T23:59:30Z");
  });
});

describe("the route's answer", () => {
  it("maps NS429 failed_job_limit to 429 failed_job_limit with the count, the limit and the time", () => {
    expect(CREATIVE_ERRORS).toContain("failed_job_limit");
    const out = mapCreativeError({ code: "NS429", message: "failed_job_limit", details: DETAIL });
    expect(out.status).toBe(429);
    // failed_jobs: the public API's own word for the count (api_creative_refusal), on this door too.
    expect(out.body).toEqual({ error: "failed_job_limit", failed_jobs: 6, limit: 5, retry_at: "2026-11-15T18:42:07Z", detail: DETAIL });
  });

  it("says null, not 0, when the detail cannot be read", () => {
    const out = mapCreativeError({ code: "NS429", message: "failed_job_limit", details: "garbled" });
    expect(out.body).toMatchObject({ error: "failed_job_limit", failed_jobs: null, limit: null, retry_at: null });
  });

  it("keeps the plan's run limit as its own answer", () => {
    const out = mapCreativeError({ code: "NS429", message: "run limit", details: "active=1 limit=1" });
    expect(out.body).toEqual({ error: "run_limit_reached", active: 1, limit: 1 });
  });

  it("is the same for a workflow start", () => {
    const out = mapWorkflowError({ code: "NS429", message: "failed_job_limit", details: DETAIL });
    expect(out.status).toBe(429);
    expect(out.body).toMatchObject({ error: "failed_job_limit", failed_jobs: 6 });
  });
});

describe("the sentence, in en / ru / uz", () => {
  for (const [lang, t] of Object.entries(dictionaries)) {
    it(`${lang}: names the count, the limit, the UTC time and the remedy, and no number without the detail`, () => {
      const known = failedJobLimitText(t, DETAIL);
      expect(known).toContain("6");
      expect(known).toContain("5");
      expect(known).toContain("2026-11-15 18:43 UTC");
      expect(known).not.toMatch(/\{\w+\}/);
      const unknown = failedJobLimitText(t, "garbled");
      expect(unknown).toBe(t.creative.failedJobLimit.unknown);
      expect(unknown.replace(/24/g, "")).not.toMatch(/\d/);
      expect(t.creative.errors.failed_job_limit.replace(/24/g, "")).not.toMatch(/\d/);
      // A workflow start refused this way reads the same words when no detail came with it.
      expect(workflowErrorMessage(t, "failed_job_limit")).toBe(t.creative.errors.failed_job_limit);
    });

    it(`${lang}: the templates carry the same placeholders as English`, () => {
      const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      const en = dictionaries.en;
      expect(holes(t.creative.failedJobLimit.counted)).toEqual(holes(en.creative.failedJobLimit.counted));
      expect(holes(t.workflows.runPage.waitingFailedJobs)).toEqual(holes(en.workflows.runPage.waitingFailedJobs));
      expect(t.workflows.waitReasons.failed_job_limit).toBeTruthy();
      expect(t.workflows.stepErrors.failed_job_limit).toBeTruthy();
    });
  }
});

describe("a workflow step that waits", () => {
  it("waits under the cap's own word, not as the run limit or credits", () => {
    expect(WAIT_CODES).toContain("failed_job_limit");
    expect(stepWaitCode({ status: "pending", error_code: "failed_job_limit" })).toBe("failed_job_limit");
    expect(stepWaitCode({ status: "failed", error_code: "failed_job_limit" })).toBeNull();
  });
});

describe("the public API and the MCP server", () => {
  it("list the code and give the remedy", () => {
    expect(JSON.stringify(openApiSpec("https://example.test"))).toContain('"failed_job_limit"');
    // The POST /creative/jobs description names this 429 too, not only the parallel-run one, with its Retry-After and retry_at.
    const post = (openApiSpec("https://example.test") as any).paths["/creative/jobs"].post.description as string;
    expect(post).toMatch(/429 failed_job_limit/);
    expect(post).toMatch(/Retry-After/);
    expect(post).toMatch(/retry_at/);
    // Not only the safety filter counts: an input picture too large to edit (source_too_large) does too.
    expect(post).toMatch(/too large/);
    expect(STUDIO_REMEDIES.failed_job_limit).toMatch(/retry_at/);
    expect(STUDIO_REMEDIES.failed_job_limit).toMatch(/do not retry before/);
    // The database's own sentence (api_creative_refusal) says the same thing.
    expect(SQL).toContain("Nothing was held or charged. Try again after %s UTC");
  });
});

describe("the public API's Retry-After", () => {
  const refusal = (retryAt: unknown) =>
    fromRpcResult({
      ok: false,
      status: 429,
      error: { code: "failed_job_limit", message: "paused", failed_jobs: 5, limit: 5, retry_at: retryAt },
    });
  const now = Date.parse("2026-11-15T12:00:00Z");

  it("names the seconds until retry_at, not a minute", () => {
    // 6 h 42 min 7 s away: a client that obeys Retry-After must not come back in 60 s.
    expect(toWire(refusal("2026-11-15T18:42:07Z"), "req_x", now).headers["retry-after"]).toBe(String(6 * 3600 + 42 * 60 + 7));
  });

  it("is at least 1 once retry_at has passed, and the generic 60 without a readable retry_at", () => {
    expect(toWire(refusal("2026-11-15T11:00:00Z"), "req_x", now).headers["retry-after"]).toBe("1");
    expect(toWire(refusal("tomorrow"), "req_x", now).headers["retry-after"]).toBe("60");
  });

  it("leaves the plan's run limit at its own value", () => {
    const run = fromRpcResult({ ok: false, status: 429, error: { code: "run_limit_reached", message: "busy", retry_after: 60 } });
    expect(toWire(run, "req_x", now).headers["retry-after"]).toBe("60");
  });
});

describe("a waiting step's sentence", () => {
  it("does not promise a start when only the oldest refusal is a day old (with 7 refused, three must leave the window)", () => {
    expect(dictionaries.en.workflows.runPage.waitingFailedJobs).not.toMatch(/the oldest of them/);
    expect(dictionaries.ru.workflows.runPage.waitingFailedJobs).not.toMatch(/самой старой/);
    expect(dictionaries.uz.workflows.runPage.waitingFailedJobs).not.toMatch(/eng eskisi/);
  });
});
