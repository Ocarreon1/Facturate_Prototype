// Espera del CAPTCHA en Chrome real con páginas sintéticas. Se omite donde no hay Chrome.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitCaptchaOverCdp } from "../core/browser-use-client.mjs";

const CHROME = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && existsSync(p));
test("CAPTCHA: continúa cuando la página ya tiene la respuesta y se rinde pronto si nadie lo resuelve", { skip: !CHROME }, async () => {
  const site = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(`<!doctype html><textarea name="g-recaptcha-response" id="g"></textarea>${q.url === "/listo" ? "<script>setTimeout(()=>g.value='x',500)</script>" : ""}`); });
  await new Promise(r => site.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${site.address().port}`;
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${mkdtempSync(join(tmpdir(), "chrome-"))}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  try {
    const ws = await new Promise((ok, no) => { let b = ""; chrome.stderr.on("data", d => { b += d; const m = b.match(/ws:\/\/\S+/); if (m) ok(m[0]); }); setTimeout(() => no(new Error("Chrome tardó")), 20_000).unref(); });
    const api = `http://${new URL(ws).host}/json/`, run = async (path, o = {}) => { const t = await (await fetch(`${api}new?${base}${path}`, { method: "PUT" })).json(); const r = await waitCaptchaOverCdp(ws, {}, { idleMs: 3000, pollMs: 100, ...o }); await fetch(`${api}close/${t.id}`); return r; };
    assert.deepEqual(await run("/listo"), { ok: true, message: "" });
    const no = await run("/nadie", { idleMs: 600 }); assert.equal(no.ok, false); assert.match(no.message, /a tiempo/);
    const t0 = Date.now(); assert.equal((await run("/nadie", { cancelled: () => true })).ok, false); assert.ok(Date.now() - t0 < 2500);
  } finally { chrome.kill(); site.closeAllConnections(); site.close(); }
});
