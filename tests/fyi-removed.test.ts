import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { registerSeoRoutes, SITEMAP_STATIC_ROUTES } from "../server/seo";
import { splitLines } from "../shared/launch-split-copy";
import { computeFeeSplit, DONATION_TIERS, NEW_LAUNCH_SPLITS } from "../shared/feeSplit";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

function filesUnder(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir)).flatMap((name) => {
    const rel = path.join(dir, name);
    return statSync(path.join(ROOT, rel)).isDirectory() ? filesUnder(rel) : /\.(tsx?|html|md|txt)$/.test(name) ? [rel] : [];
  });
}

// Anything that ties GoodBags to the $FYI token or a buyback of it
const FYI_TIES = /\$FYI|FYI buyback|FYI token|buys? FYI|for FYI through|FYI Buyback|buyback dashboard|referral credits? go|FYI_TOKEN_MINT|FYI_COIN_FEE_WALLET|featured-project|\/api\/buyback|\/buyback["'`]/i;

test("no page, component, server file, crawler HTML, llms file or README ties GoodBags to $FYI", () => {
  const files = [
    ...filesUnder("client/src"),
    ...filesUnder("server"),
    ...filesUnder("shared"),
    "client/index.html",
    "README.md",
    ...["client/public/llms.txt", "client/public/llms-full.txt"].filter((f) => existsSync(path.join(ROOT, f))),
  ];
  const hits = files.flatMap((file) => read(file).split("\n").map((line, i) => [file, i + 1, line] as const))
    .filter(([, , line]) => FYI_TIES.test(line))
    .map(([file, n, line]) => `${file}:${n}: ${line.trim()}`);
  assert.deepEqual(hits, []);
});

test("the buyback page, service, job, routes and featured $FYI card are gone", () => {
  for (const file of ["server/buyback-service.ts", "client/src/pages/buyback.tsx", "client/src/components/fyi-coin.tsx", "client/src/components/featured-project.tsx"]) {
    assert.ok(!existsSync(path.join(ROOT, file)), `${file} still exists`);
  }
  const routes = read("server/routes.ts");
  assert.ok(!routes.includes("buybackService"), "routes still use the buyback service");
  assert.ok(!/app\.(get|post)\("\/api\/(admin\/)?buyback/.test(routes), "a buyback route is still registered");
  assert.ok(!routes.includes('"/api/config/featured-project"'));
  assert.ok(!/setInterval|startAutoBuyback|initBuybackService/.test(routes + read("server/index.ts")), "a buyback job is still scheduled");
  assert.ok(!read("client/src/App.tsx").includes('path="/buyback"'));
  const pkg = JSON.parse(read("package.json"));
  assert.ok(!("@jup-ag/api" in pkg.dependencies), "the Jupiter swap client is no longer needed");
});

test("the sitemap no longer lists the buyback page", async () => {
  assert.ok(!SITEMAP_STATIC_ROUTES.includes("/buyback"));
  const app = express();
  registerSeoRoutes(app, async () => []);
  const server = app.listen(0);
  try {
    const xml = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/sitemap.xml`)).text();
    assert.ok(!xml.includes("buyback"));
  } finally {
    server.close();
  }
});

test("new fee-share configs pay only the creator and the charity, with BPS summing to 10000", () => {
  for (const tier of DONATION_TIERS) {
    const split = computeFeeSplit(tier);
    assert.equal(split.charityBps + split.creatorBps, 10000, `tier ${tier}`);
    assert.equal(split.buybackBps, 0);
  }
  const sdk = read("server/bags-sdk.ts");
  const config = sdk.slice(sdk.indexOf("export async function createFeeShareConfig"), sdk.indexOf("export async function createLaunchTransaction"));
  assert.deepEqual([...config.matchAll(/addClaimer\((\w+), (\w+)\)/g)].map((m) => `${m[1]}:${m[2]}`), [
    "creatorPubkey:creatorBps", "charityWalletFromTwitter:charityBps",
    "creatorPubkey:creatorBps", "charityPubkey:charityBps",
  ]);
  assert.ok(!config.includes("platformPubkey"), "the buyback wallet is never a claimer on a new coin");
  assert.match(config, /if \(buybackBps !== 0 \|\| totalBps !== TOTAL_FEE_BPS\)/);
});

test("the split shown to creators and in the charity permission email has no buyback line", () => {
  for (const tier of DONATION_TIERS) {
    assert.deepEqual(splitLines(tier).map((l) => l.label), ["Charity", "You (creator, including the 25% deployer share)"]);
  }
  assert.ok(NEW_LAUNCH_SPLITS.every((s) => s.buybackPercent === 0));
});

test("token pages show a buyback share only for coins that have one on-chain", () => {
  const page = read("client/src/pages/token-detail.tsx");
  assert.match(page, /\{split\.buybackPercent > 0 && \(/);
  assert.match(page, /const buybackBps = token\.buybackBps \?\? ORIGINAL_BUYBACK_BPS;/);
  // The charity portal shows the stored split exactly: 0 is a real value
  const routes = read("server/routes.ts");
  assert.match(routes, /buybackBps: token\.buybackBps \?\? 500,/);
  assert.match(routes, /creatorBps: token\.creatorBps \?\? 2000,/);
});
