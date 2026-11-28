// The same hard deadline covers the configuration route and the anonymous page.
const origin = `http://127.0.0.1:${process.env.PORT || 3000}`;
const options = { redirect: "manual", signal: AbortSignal.timeout(4_000) };

try {
  const [config, login] = await Promise.all([
    fetch(`${origin}/api/health`, options),
    fetch(`${origin}/login`, options),
  ]);
  const html = login.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "text/html";
  process.exit(config.status === 204 && login.status === 200 && html ? 0 : 1);
} catch {
  process.exit(1);
}
