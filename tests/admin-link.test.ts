import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { registerSeoRoutes, ROBOTS_TXT, buildSitemap } from "../server/seo";
import { serveStatic } from "../server/static";

const ROOT = path.resolve(import.meta.dirname, "..");

// Render the real footer: bundle it (aliases, image and video imports stubbed), then render to HTML
async function renderFooter(): Promise<string> {
  const outDir = path.join(ROOT, "node_modules/.cache/admin-link-test");
  mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, "footer.mjs");
  await build({
    entryPoints: [path.join(ROOT, "client/src/components/footer.tsx")],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    outfile,
    logLevel: "silent",
    alias: { "@": path.join(ROOT, "client/src"), "@assets": path.join(ROOT, "attached_assets"), "@shared": path.join(ROOT, "shared") },
    loader: { ".png": "empty", ".mp4": "empty", ".svg": "empty" },
    packages: "external",
  });
  const { Footer } = await import(outfile);
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { Router } = await import("wouter");
  return renderToString(React.createElement(Router, { ssrPath: "/" }, React.createElement(Footer)));
}

test("the footer renders a discreet admin link to /admin/charities", async () => {
  const html = await renderFooter();
  const links = [...html.matchAll(/<a [^>]*data-testid="link-admin"[^>]*>(.*?)<\/a>/g)];
  assert.equal(links.length, 1, "exactly one admin link");
  const [tag, inner] = [links[0][0], links[0][1]];
  assert.match(tag, /href="\/admin\/charities"/);
  assert.match(tag, /aria-label="Admin"/);
  assert.match(tag, /title="Admin"/);
  assert.match(inner, /lucide-lock/);
  assert.ok(!/>[^<]*\w[^<]*</.test(inner.replace(/<svg.*<\/svg>/s, "")), "icon only, no visible text");
});

test("the footer shows the version from package.json next to the copyright line", async () => {
  const { version } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const html = await renderFooter();
  const label = html.match(/<span[^>]*data-testid="text-app-version"[^>]*>(.*?)<\/span>/);
  assert.ok(label, "version label missing");
  assert.equal(label[1].replace(/<!-- -->/g, ""), `v${version}`);
  assert.ok(html.indexOf("All rights reserved.") < html.indexOf('data-testid="text-app-version"'));
});

test("no other client page links to the admin area", () => {
  const hits = execSync(`grep -rln '"/admin' client/src || true`, { cwd: ROOT, encoding: "utf8" }).trim().split("\n").filter(Boolean).sort();
  assert.deepEqual(hits, ["client/src/App.tsx", "client/src/components/footer.tsx"]);
});

// ---- Admin pages stay out of search ----

let server: Server;
const url = (p: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}${p}`;

before(async () => {
  const dist = mkdtempSync(path.join(os.tmpdir(), "goodbags-dist-"));
  writeFileSync(path.join(dist, "index.html"), "<!DOCTYPE html><html><head><title>GoodBags</title></head><body></body></html>");
  const app = express();
  registerSeoRoutes(app, async () => []);
  serveStatic(app, dist);
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
});
after(() => server.close());

for (const p of ["/admin/charities", "/admin", "/admin/charities?tab=approved"]) {
  test(`${p} carries noindex (meta tag and X-Robots-Tag header)`, async () => {
    const res = await fetch(url(p));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
    const html = await res.text();
    assert.match(html, /<meta name="robots" content="noindex, nofollow" \/><\/head>/);
  });
}

test("public pages are not marked noindex", async () => {
  for (const p of ["/", "/charities", "/administration-guide"]) {
    const res = await fetch(url(p));
    assert.equal(res.headers.get("x-robots-tag"), null, p);
    assert.ok(!(await res.text()).includes("noindex"), p);
  }
});

test("robots.txt disallows /admin and nothing else", async () => {
  const text = await (await fetch(url("/robots.txt"))).text();
  assert.equal(text, ROBOTS_TXT);
  assert.deepEqual(text.match(/^Disallow: .*$/gm), ["Disallow: /admin"]);
  assert.match(text, /^Allow: \/$/m);
});

test("admin pages are not in the sitemap, llms.txt or crawler HTML", () => {
  assert.ok(!buildSitemap([]).includes("/admin"));
  for (const file of ["client/index.html", "client/public/llms.txt", "client/public/llms-full.txt"]) {
    const full = path.join(ROOT, file);
    if (existsSync(full)) assert.ok(!readFileSync(full, "utf8").includes("/admin"), file);
  }
});
