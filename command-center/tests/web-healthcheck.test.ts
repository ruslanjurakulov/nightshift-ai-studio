import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { isPublicApiPath } from "@/lib/public-paths";

const settings = vi.hoisted(() => ({ url: "", key: "" }));
vi.mock("@/lib/config", () => ({
  get SUPABASE_URL() { return settings.url; },
  get SUPABASE_ANON_KEY() { return settings.key; },
}));

describe("empty web readiness response", () => {
  it("answers 204 with plausible configuration, and 503 with absent or invalid configuration", async () => {
    expect(GET().status).toBe(503);
    settings.key = "synthetic-test-credential";
    settings.url = "invalid";
    expect(GET().status).toBe(503);
    settings.url = "https://supabase.test";
    const response = GET();
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
  });

  it("admits only the exact readiness path without a browser session", () => {
    expect(isPublicApiPath("/api/health")).toBe(true);
    expect(isPublicApiPath("/api/health/private")).toBe(false);
  });
});

const run = promisify(execFile);
async function probe(config: number, login: number, contentType: string) {
  const server = createServer((request, response) => {
    if (request.url === "/api/health") {
      response.writeHead(config).end();
    } else {
      response.writeHead(login, { "content-type": contentType, location: "/api/health" }).end("sign-in");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Could not bind the local probe fixture");
    const script = new URL("../scripts/web-healthcheck.mjs", import.meta.url).pathname;
    return await run(process.execPath, [script, String(address.port)]).then(() => 0, (error: { code: number }) => error.code);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

describe("Docker web health command against a local HTTP server", () => {
  it.each([
    [204, 200, "text/html; charset=utf-8", 0],
    [204, 307, "text/html", 1],
    [204, 404, "text/html", 1],
    [204, 200, "application/json", 1],
    [503, 200, "text/html", 1],
    [200, 200, "text/html", 1],
  ])("config %s, sign-in %s and %s produce exit %s", async (config, login, contentType, code) => {
    expect(await probe(config, login, contentType)).toBe(code);
  });
});
