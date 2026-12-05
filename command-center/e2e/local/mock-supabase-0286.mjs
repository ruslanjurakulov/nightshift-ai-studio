// A loopback stand-in for Supabase for e2e/local/owner-analytics-second-factor.spec.ts (migration 0286). It answers the auth
// server's /user for one synthetic owner and refuses every owner_analytics_* read the way 0286 does (NS401 'mfa_required');
// owner_analytics_is_owner answers true, every other read answers no rows. Nothing here talks to a real project.
import http from "node:http";

const PORT = Number(process.env.MOCK_SUPABASE_PORT ?? 54386);
const USER = {
  id: "00000000-0000-4000-8000-0000000002a6",
  aud: "authenticated",
  role: "authenticated",
  email: "owner@example.test",
  app_metadata: { provider: "email" },
  user_metadata: {},
  factors: [],
  created_at: "2026-01-01T00:00:00Z",
};
export const calls = [];

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const url = new URL(req.url ?? "/", "http://x");
    const send = (status, json) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    };
    calls.push(`${req.method} ${url.pathname}`);
    if (url.pathname === "/auth/v1/user") return send(200, USER);
    if (url.pathname.startsWith("/auth/v1/factors") || url.pathname.startsWith("/auth/v1/")) return send(200, {});
    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z0-9_]+)$/);
    if (rpc) {
      const name = rpc[1];
      if (name === "owner_analytics_is_owner" || name === "is_platform_admin") return send(200, true);
      // One organization, so the (app) layout does not send a signed-in caller with none to /welcome.
      if (name === "my_organizations") {
        return send(200, [{ id: "00000000-0000-4000-8000-0000000002a7", name: "Lab", slug: "lab", role: "owner", is_default: true }]);
      }
      // The Models hub needs one model to draw anything; its balances and model activity are 0286's and refuse.
      if (name === "model_registry_admin") {
        return send(200, [{ id: "lab-a", provider: "kling", display_name: "Lab Clip A", capabilities: ["t2v"], availability: "ga",
          verified_at: "2026-11-01T00:00:00Z" }]);
      }
      if (name.startsWith("owner_analytics_")) {
        return send(400, { code: "NS401", message: "mfa_required", details: null, hint: null });
      }
      return send(200, []);
    }
    if (url.pathname === "/__calls") return send(200, calls);
    return send(200, []);
  });
});
server.listen(PORT, "127.0.0.1", () => console.log(`mock supabase on ${PORT}`));
