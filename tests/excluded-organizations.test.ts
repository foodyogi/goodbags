import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import {
  EXCLUDED_ORGANIZATIONS,
  EXCLUDED_ORGANIZATION_MESSAGE,
  isExcludedOrganization,
  withoutExcludedOrganizations,
} from "../shared/excluded-organizations";
import { CHARITY_STATUS, VETTED_CHARITIES, charityApplicationSchema, type Charity } from "../shared/schema";
import { seedPublicCharities } from "../server/charity-fallback";
import { charitiesToExclude, seedUpdateFor } from "../server/charity-onboarding";
import { buildSitemap } from "../server/seo";

const ROOT = path.resolve(import.meta.dirname, "..");
const ROUTES = readFileSync(path.join(ROOT, "server/routes.ts"), "utf8");
const POLICY_NAMES = [
  "ACLU", "Amnesty International USA", "Human Rights Watch", "Greenpeace", "350.org",
  "Climate Action Network", "NAACP", "Southern Poverty Law Center", "Planned Parenthood",
];

test("the exclusion list covers the policy's organizations, by id, EIN, name and X handle", () => {
  for (const name of POLICY_NAMES) assert.ok(isExcludedOrganization({ name }), name);
  assert.ok(isExcludedOrganization({ id: "aclu" }));
  assert.ok(isExcludedOrganization({ id: "planned-parenthood" }));
  assert.ok(isExcludedOrganization({ ein: "13-2875808" })); // Human Rights Watch
  assert.ok(isExcludedOrganization({ registrationNumber: "520851555" })); // Amnesty International USA
  assert.ok(isExcludedOrganization({ name: "  amnesty international, usa " }));
  assert.ok(isExcludedOrganization({ twitterHandle: "@PPact" }));
  assert.ok(isExcludedOrganization({ twitterHandle: "splcenter" }));
  assert.equal(EXCLUDED_ORGANIZATIONS.length, 9);
});

test("unrelated charities are not excluded", () => {
  for (const org of [
    { id: "sierra-club-foundation", name: "Sierra Club Foundation", twitterHandle: "SierraClub" },
    { id: "climate-reality", name: "Climate Reality Project", twitterHandle: "ClimateReality" },
    { id: "food-yoga-international", name: "Food Yoga International", twitterHandle: "fflglobal" },
    { name: "Planned Parenthood of Greater Ohio Animal Rescue" },
    { ein: "123456789" },
    {},
  ]) {
    assert.equal(isExcludedOrganization(org), false, JSON.stringify(org));
  }
});

test("excluded organizations are not in the seed list, the fallback directory or the sync list", () => {
  assert.deepEqual(VETTED_CHARITIES.filter((c) => isExcludedOrganization(c)).map((c) => c.id), []);
  assert.deepEqual(seedPublicCharities().filter((c) => isExcludedOrganization(c)).map((c) => c.id), []);

  const list = ROUTES.slice(ROUTES.indexOf("const verifiedHandles"), ROUTES.indexOf("let updated = 0;"));
  const entries = [...list.matchAll(/'([^']+)': '([^']+)'/g)].map(([, id, handle]) => ({ id, twitterHandle: handle }));
  assert.ok(entries.length > 50);
  assert.deepEqual(entries.filter((e) => isExcludedOrganization(e)), []);
});

test("the public directory, the public API and the launch form search drop excluded organizations", () => {
  // Directory and launch form (local charities): only approved records, and the list filter
  assert.match(ROUTES, /res\.json\(withoutExcludedOrganizations\(charities\)\.map\(toPublicCharity\)\)/);
  // Launch form search, Change API results and the Change detail lookup
  assert.match(ROUTES, /withoutExcludedOrganizations\(results\.nonprofits\)\.map/);
  assert.match(ROUTES, /if \(!nonprofit \|\| isExcludedOrganization\(nonprofit\)\)/);

  const changeResults = [
    { id: "c1", name: "Greenpeace Fund", ein: null },
    { id: "c2", name: "Some Animal Rescue", ein: "111111111" },
    { id: "c3", name: "Southern Poverty Law Center, Inc.", ein: "63-0598743" },
  ];
  assert.deepEqual(withoutExcludedOrganizations(changeResults).map((c) => c.id), ["c2"]);
});

test("excluded organizations are not in the sitemap, llms.txt or crawler HTML", () => {
  const files = ["client/index.html", "client/public/llms.txt", "client/public/llms-full.txt"].map((f) => path.join(ROOT, f));
  const texts = [buildSitemap([]), ...files.filter(existsSync).map((f) => readFileSync(f, "utf8"))];
  for (const text of texts) {
    for (const name of POLICY_NAMES) assert.ok(!text.includes(name), name);
  }
});

test("the application can't be submitted for an excluded organization, with a polite message", () => {
  const base = {
    description: "An organization applying to GoodBags",
    category: "community",
    website: "https://example.org",
    email: "info@example.org",
    payoutMethod: "wallet" as const,
    walletAddress: "3psK7Pga1yoEhiMVdEjHrpNvEZiLvHwytrntFqRwwsUr",
  };
  for (const extra of [{ name: "American Civil Liberties Union" }, { name: "Another Name", registrationNumber: "13-1644147" }]) {
    const parsed = charityApplicationSchema.safeParse({ ...base, ...extra });
    assert.ok(!parsed.success);
    const issue = parsed.error.issues.find((i) => i.path[0] === "name");
    assert.equal(issue?.message, EXCLUDED_ORGANIZATION_MESSAGE);
    assert.match(EXCLUDED_ORGANIZATION_MESSAGE, /does not list political advocacy organizations/);
  }
  assert.ok(charityApplicationSchema.safeParse({ ...base, name: "Some Animal Rescue" }).success);
  // The EIN check rejects before the form, using Every.org's name for the organization
  assert.match(ROUTES, /isExcludedOrganization\(\{ name: nonprofit\.name, ein: nonprofit\.ein \?\? cleanEin \}\)/);
});

const row = (fields: Partial<Charity>) => ({ id: "x", name: "Org", status: CHARITY_STATUS.APPROVED, ...fields }) as Charity;

test("matching database records are hidden as excluded, never deleted, and tokens are not changed", () => {
  const rows = [
    row({ id: "aclu", name: "ACLU" }),
    row({ id: "uuid-1", name: "Planned Parenthood Federation of America", status: CHARITY_STATUS.EMAIL_VERIFIED }),
    row({ id: "naacp", name: "NAACP", status: CHARITY_STATUS.EXCLUDED }),
    row({ id: "food-yoga-international", name: "Food Yoga International" }),
  ];
  assert.deepEqual(charitiesToExclude(rows).map((c) => c.id), ["aclu", "uuid-1"]);

  const storage = readFileSync(path.join(ROOT, "server/storage.ts"), "utf8");
  const method = storage.slice(storage.indexOf("async excludePoliticalAdvocacyOrganizations"), storage.indexOf("async getTokensForCharity"));
  assert.match(method, /updateCharityStatus\(charity\.id, CHARITY_STATUS\.EXCLUDED\)/);
  assert.match(method, /action: "CHARITY_EXCLUDED"/);
  assert.ok(!/delete|launchedTokens|updateLaunchedToken/.test(method), "must not delete records or change tokens");
});

test("the startup seed never revives an excluded record", () => {
  const seed = { twitterHandle: "ACLU", payoutMethod: "twitter", countryCode: "US", countryName: "United States" };
  assert.deepEqual(seedUpdateFor({ status: CHARITY_STATUS.EXCLUDED, emailVerifiedAt: null, xHandleVerified: false }, seed), {});
  const storage = readFileSync(path.join(ROOT, "server/storage.ts"), "utf8");
  const seedFn = storage.slice(storage.indexOf("async seedDefaultCharities"));
  assert.match(seedFn, /if \(isExcludedOrganization\(charity\)\) continue;/);
  assert.match(seedFn, /await this\.excludePoliticalAdvocacyOrganizations\(\);/);
});

test("excluded records are shown only in the admin Excluded list", () => {
  const pending = ROUTES.slice(ROUTES.indexOf('app.get("/api/admin/charities/pending"'), ROUTES.indexOf("// Confirm X handle, admin edit"));
  assert.match(pending, /isAdminAuthorized\(adminSecret\)/);
  assert.match(pending, /c\.status === CHARITY_STATUS\.EXCLUDED/);
  const admin = readFileSync(path.join(ROOT, "client/src/pages/admin-charities.tsx"), "utf8");
  assert.match(admin, /data-testid="list-excluded"/);
  assert.match(admin, /<details/);
});

test("the excluded EINs are exactly the IRS-confirmed values", () => {
  const eins = EXCLUDED_ORGANIZATIONS.flatMap((o) => o.eins.map((ein) => `${o.ids[0]} ${ein}`)).sort();
  assert.deepEqual(eins, [
    "aclu 133871360", // American Civil Liberties Union Inc
    "aclu 136213516", // ACLU Foundation
    "amnesty-international 520851555",
    "human-rights-watch 132875808",
    "planned-parenthood 131644147",
    "splc 630598743",
  ]);
});
