#!/usr/bin/env node
// Lab-only upstream for the 330 s bound of deploy/Caddyfile's /api/brain/turn block (docs/studio/STREAM_PROXY_MEASUREMENT.md,
// "The 330 s bound"). Nothing imports it and no compose service runs it; it binds 127.0.0.1 only and calls nothing.
//
//   node tools/stream_lab/bound_upstream.mjs 4181
//
// ?mode=late    no headers for 345 s, then a JSON answer: what a JSON (unstreamed) turn that overran would look like;
// ?mode=silent  one NDJSON line, then nothing for 345 s: a stream whose writer died;
// ?mode=pings   one line, then a ping every 10 s (lib/server/brain/stream.ts PING_MS) for 400 s: a live stream longer than 330 s.
import http from "node:http";

const port = Number(process.argv[2] ?? "4181");
http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    const mode = new URL(req.url ?? "/", "http://lab").searchParams.get("mode");
    const t0 = Date.now();
    const line = (type) => res.write(JSON.stringify({ type, t: Date.now() - t0 }) + "\n");
    if (mode === "late") {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}\n");
      }, 345_000);
      return;
    }
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store, no-transform" });
    line("phase");
    if (mode === "silent") {
      setTimeout(() => { line("late"); res.end(); }, 345_000);
      return;
    }
    const timer = setInterval(() => {
      line("ping");
      if (Date.now() - t0 > 400_000) { clearInterval(timer); res.end(); }
    }, 10_000);
    res.on("close", () => clearInterval(timer));
  });
}).listen(port, "127.0.0.1", () => process.stdout.write(`bound upstream on 127.0.0.1:${port}\n`));
