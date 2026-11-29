import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  charitySearchFields,
  filterBySearch,
  launchRequestSearchFields,
  matchesSearch,
} from "../client/src/lib/admin-search";

const ROOT = path.resolve(import.meta.dirname, "..");

const charities = [
  { id: "julianas-animal-sanctuary", name: "Juliana's Animal Sanctuary", twitterHandle: "julianasfarm", website: "https://julianasanimalsanctuary.org", email: null, registrationNumber: null },
  { id: "f97cb4f7-e20a-410b-8227-085181a84080", name: "Happy Tails Rescue", twitterHandle: "happytails", website: "https://happytails.org", email: "hello@happytails.org", registrationNumber: "123456789" },
  { id: "food-yoga-international", name: "Food Yoga International", twitterHandle: "fflglobal", website: "https://foodyoga.org", email: null, registrationNumber: null },
];
const names = (q: string) => filterBySearch(charities, charitySearchFields, q).map((c) => c.name);

test("filters by name, case-insensitive", () => {
  assert.deepEqual(names("juliana"), ["Juliana's Animal Sanctuary"]);
  assert.deepEqual(names("FOOD YOGA"), ["Food Yoga International"]);
  assert.deepEqual(names("  tails "), ["Happy Tails Rescue"]);
});

test("filters by id", () => {
  assert.deepEqual(names("f97cb4f7"), ["Happy Tails Rescue"]);
  assert.deepEqual(names("food-yoga-international"), ["Food Yoga International"]);
});

test("filters by X handle, with or without @", () => {
  assert.deepEqual(names("julianasfarm"), ["Juliana's Animal Sanctuary"]);
  assert.deepEqual(names("@FFLGLOBAL"), ["Food Yoga International"]);
});

test("filters by EIN, with or without the dash, and by website and email", () => {
  assert.deepEqual(names("12-3456789"), ["Happy Tails Rescue"]);
  assert.deepEqual(names("123456789"), ["Happy Tails Rescue"]);
  assert.deepEqual(names("foodyoga.org"), ["Food Yoga International"]);
  assert.deepEqual(names("hello@happy"), ["Happy Tails Rescue"]);
  assert.deepEqual(names("no such charity"), []);
});

test("an empty search shows everything", () => {
  assert.equal(names("").length, 3);
  assert.equal(names("   ").length, 3);
  assert.equal(matchesSearch([null, undefined], ""), true);
  assert.equal(filterBySearch(undefined, charitySearchFields, "x").length, 0);
});

test("launch requests also match coin name, ticker and creator wallet", () => {
  const requests = [
    { id: "r1", charityName: "Happy Tails Rescue", charityId: "happy-tails", charityEmail: null, coinName: "Happy Tails Coin", coinSymbol: "TAILS", creatorWallet: "8UjmkVVLqBrrMsRkcBWQadQWCzWgWaHnxztwhJ1c8RTP" },
    { id: "r2", charityName: "River Clean Alliance", charityId: "chg-1", charityEmail: "team@riverclean.org", coinName: "River Coin", coinSymbol: "RIVER", creatorWallet: "3psK7Pga1yoEhiMVdEjHrpNvEZiLvHwytrntFqRwwsUr" },
  ];
  const ids = (q: string) => filterBySearch(requests, launchRequestSearchFields, q).map((r) => r.id);
  assert.deepEqual(ids("river coin"), ["r2"]);
  assert.deepEqual(ids("$tails"), ["r1"]);
  assert.deepEqual(ids("tails"), ["r1"]);
  assert.deepEqual(ids("3psK7Pga"), ["r2"]);
  assert.deepEqual(ids("happy-tails"), ["r1"]);
  assert.deepEqual(ids("riverclean.org"), ["r2"]);
});

// ---- The search bar: count and clear ----

let SearchBar: (props: Record<string, unknown>) => any;
let render: (props: Record<string, unknown>) => string;

before(async () => {
  const outDir = path.join(ROOT, "node_modules/.cache/admin-search-test");
  mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, "admin-search-bar.mjs");
  await build({
    entryPoints: [path.join(ROOT, "client/src/components/admin-search-bar.tsx")],
    bundle: true, format: "esm", platform: "node", jsx: "automatic", outfile, logLevel: "silent",
    alias: { "@": path.join(ROOT, "client/src"), "@shared": path.join(ROOT, "shared") },
    packages: "external",
  });
  const mod = await import(outfile);
  SearchBar = mod.AdminSearchBar;
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  render = (props) => renderToString(React.createElement(SearchBar, props)).replace(/<!-- -->/g, "");
});

test("the search bar shows the count like \"12 of 296\"", () => {
  const html = render({ value: "food", onChange: () => {}, shown: 12, total: 296 });
  assert.match(html, /data-testid="text-admin-search-count"[^>]*>12 of 296</);
  assert.match(html, /value="food"/);
});

test("the clear button appears only with a search, and clears it", () => {
  assert.ok(!render({ value: "", onChange: () => {}, shown: 296, total: 296 }).includes("button-clear-admin-search"));
  let cleared: string | undefined;
  const tree = SearchBar({ value: "food", onChange: (v: string) => { cleared = v; }, shown: 12, total: 296 });
  const clear = (tree.props.children as any[]).find((child) => child?.props?.["data-testid"] === "button-clear-admin-search");
  assert.ok(clear, "clear button rendered");
  clear.props.onClick();
  assert.equal(cleared, "");
});

test("the admin page filters every list with one search kept across tabs", () => {
  const page = readFileSync(path.join(ROOT, "client/src/pages/admin-charities.tsx"), "utf8");
  // The search state lives above the tabs, so switching tabs keeps it
  const searchBar = page.indexOf("<AdminSearchBar value={search} onChange={setSearch}");
  assert.ok(searchBar > 0 && searchBar < page.indexOf('<Tabs defaultValue="awaiting"'));
  // Debounced
  assert.match(page, /setTimeout\(\(\) => setQuery\(search\), \d+\)/);
  for (const list of [
    "filterBySearch(data?.awaitingApproval, charitySearchFields, query)",
    "filterBySearch(data?.pending, charitySearchFields, query)",
    "filterBySearch(approvedCharities, charitySearchFields, query)",
    "filterBySearch(data?.merged,",
    "filterBySearch(data?.excluded,",
    "filterBySearch(launchRequestData?.requests, launchRequestSearchFields, query)",
  ]) {
    assert.ok(page.includes(list), list);
  }
  // Each list renders its filtered version
  for (const rendered of ["awaitingApproval.map(", "pendingCharities.map(", "approvedList.map(", "mergedList.map(", "excludedList.map(", "requests={launchRequestList}"]) {
    assert.ok(page.includes(rendered), rendered);
  }
});
