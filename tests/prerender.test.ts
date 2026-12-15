import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { serveStatic } from "../server/static";
import { SITEMAP_STATIC_ROUTES } from "../server/seo";
import { PAGE_META, DEFAULT_TITLE, normalizePath, prerenderFileName } from "../shared/page-meta";
import { injectPage, rewriteAssets } from "../script/prerender";

const ROOT = path.resolve(import.meta.dirname, "..");
const TEMPLATE = readFileSync(path.join(ROOT, "client/index.html"), "utf8");

// A built dist: dist/public (SPA shell) and dist/prerender (one file per public page)
let server: Server;
before(async () => {
  const dist = mkdtempSync(path.join(os.tmpdir(), "goodbags-prerender-"));
  mkdirSync(path.join(dist, "public"));
  mkdirSync(path.join(dist, "prerender"));
  writeFileSync(path.join(dist, "public/index.html"), "<html><head><title>shell</title></head><body><div id=\"root\"></div></body></html>");
  for (const route of ["/", "/faq"]) {
    writeFileSync(path.join(dist, "prerender", prerenderFileName(route)), `<html><body><h1>page ${route}</h1></body></html>`);
  }
  const app = express();
  serveStatic(app, path.join(dist, "public"));
  server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
});
after(() => server.close());
const get = async (p: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${p}`)).text();

test("a public page gets its prerendered HTML, with or without a trailing slash or query", async () => {
  assert.match(await get("/"), /<h1>page \/<\/h1>/);
  assert.match(await get("/faq"), /<h1>page \/faq<\/h1>/);
  assert.match(await get("/faq/"), /<h1>page \/faq<\/h1>/);
  assert.match(await get("/faq?x=1"), /<h1>page \/faq<\/h1>/);
});

test("HEAD describes the same file as GET", async () => {
  const at = (m: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/faq`, { method: m });
  const [g, h] = [await at("GET"), await at("HEAD")];
  assert.equal(h.headers.get("content-length"), g.headers.get("content-length"));
  assert.equal(h.headers.get("etag"), g.headers.get("etag"));
});

test("other routes, and public pages without a prerendered file, get the SPA shell", async () => {
  for (const p of ["/dashboard", "/tokens/abc", "/terms", "/admin/charities", "/faq//", "/../../etc/passwd"]) {
    assert.match(await get(p), /<title>shell<\/title>/, p);
  }
});

test("every sitemap page has its own title and description", () => {
  for (const route of SITEMAP_STATIC_ROUTES) assert.ok(PAGE_META[route], `${route} missing from shared/page-meta.ts`);
  const titles = Object.values(PAGE_META).map((m) => m.title);
  assert.equal(new Set(titles).size, titles.length, "titles are unique");
  assert.equal(PAGE_META["/"].title, DEFAULT_TITLE);
  assert.ok(TEMPLATE.includes(`<title>${DEFAULT_TITLE}</title>`), "homepage title matches client/index.html");
  for (const m of Object.values(PAGE_META)) assert.ok(!m.title.includes("—") && !m.description.includes("—"), "no em dashes");
});

test("injectPage sets the page's head tags and puts its markup in #root", () => {
  const html = injectPage(TEMPLATE, "/faq", PAGE_META["/faq"], "<h1>FAQ</h1>");
  assert.equal(html.match(/<title>/g)?.length, 1);
  assert.match(html, /<title>FAQ: Charity Coins, Fee Splits and Payouts \| GoodBags<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/goodbags.tech\/faq" \/>/);
  assert.match(html, /<meta property="og:url" content="https:\/\/goodbags.tech\/faq" \/>/);
  assert.match(html, /<meta property="og:title" content="FAQ: Charity Coins/);
  assert.match(html, /<meta name="twitter:title" content="FAQ: Charity Coins/);
  assert.equal(html.match(/<meta name="description"/g)?.length, 1);
  assert.match(html, /<div id="root"><h1>FAQ<\/h1><\/div>/);
});

test("normalizePath", () => {
  assert.equal(normalizePath("/"), "/");
  assert.equal(normalizePath("/faq/"), "/faq");
  assert.equal(normalizePath("/faq?a=1#b"), "/faq");
  assert.equal(normalizePath(""), "/");
  assert.equal(normalizePath("/faq//"), "/faq/", "only one trailing slash, like the client router");
});

test("llms.txt is plain text that names every public page", () => {
  const llms = readFileSync(path.join(ROOT, "client/public/llms.txt"), "utf8");
  assert.ok(!llms.toLowerCase().includes("<!doctype html"));
  for (const route of Object.keys(PAGE_META)) assert.ok(llms.includes(`https://goodbags.tech${route}`), route);
});

test("rewriteAssets points dev asset paths at the hashed build files", () => {
  const files = ["logo_white-yS-HLCst.png", "logo_white_big-AAAAAAAA.png", "clip-C_t_CZoF.mp4"];
  const html = '<img src="/@fs/home/goodbags(1)/attached_assets/logo_white.png"><video src="/src/assets/clip.mp4"></video><div style="background:url(/src/assets/clip.mp4)"></div><img src="/@fs/a/missing.png">';
  const missing: string[] = [];
  const out = rewriteAssets(html, files, (m) => missing.push(m));
  assert.equal(out, '<img src="/assets/logo_white-yS-HLCst.png"><video src="/assets/clip-C_t_CZoF.mp4"></video><div style="background:url(/assets/clip-C_t_CZoF.mp4)"></div><img src="/@fs/a/missing.png">');
  assert.equal(missing.length, 1);
});
