import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CHARITY_STATUS, type Charity } from "../shared/schema";
import { toPublicCharity } from "../shared/public";
import { isCharityOnboarded } from "../shared/charities";
import {
  findDuplicateCharities,
  registerCharityOnboardingRoutes,
  seedUpdateFor,
  type CharityOnboardingDeps,
} from "../server/charity-onboarding";

const ADMIN = "test-admin-secret";
const WALLET = "3psK7Pga1yoEhiMVdEjHrpNvEZiLvHwytrntFqRwwsUr";
const APPLICATION_ID = "f97cb4f7-e20a-410b-8227-085181a84080";

function charity(fields: Partial<Charity>): Charity {
  return {
    id: "id", name: "Charity", description: null, category: "other", website: null, email: null,
    walletAddress: null, twitterHandle: null, xHandleVerified: false, payoutMethod: "wallet",
    status: CHARITY_STATUS.PENDING, source: "manual", isDefault: false, isFeatured: false, logoUrl: null,
    createdBy: null, emailVerificationToken: null, emailVerifiedAt: null, walletVerificationNonce: null,
    walletVerifiedAt: null, verifiedAt: null, lastContactedAt: null, registrationNumber: null,
    submitterWallet: null, everyOrgId: null, everyOrgSlug: null, everyOrgVerified: false,
    everyOrgVerifiedAt: null, everyOrgName: null, everyOrgDescription: null, everyOrgWebsite: null,
    everyOrgLogoUrl: null, everyOrgIsDisbursable: false, changeId: null, countryCode: null,
    countryName: null, createdAt: new Date(0), updatedAt: new Date(0),
    ...fields,
  };
}

// Juliana's as seeded in the directory, and the application that was saved with a website as its handle
const directoryJulianas = () => charity({
  id: "julianas-animal-sanctuary", name: "Juliana's Animal Sanctuary", category: "animals",
  website: "https://julianasanimalsanctuary.org", twitterHandle: "julianasfarm", payoutMethod: "twitter",
  status: CHARITY_STATUS.APPROVED, countryCode: "CO", isFeatured: true,
});
const julianasApplication = () => charity({
  id: APPLICATION_ID, name: "Juliana's Animal Sanctuary Inc", category: "animals",
  website: "https://www.julianasanimalsanctuary.org/", email: "info@julianasanimalsanctuary.org",
  twitterHandle: "julianasfarm.org", payoutMethod: "twitter", status: CHARITY_STATUS.EMAIL_VERIFIED,
  emailVerifiedAt: new Date("2026-11-20"), registrationNumber: "123456789", everyOrgVerified: true,
  everyOrgId: "eo-1", everyOrgSlug: "julianas", everyOrgName: "Juliana's Animal Sanctuary Inc",
});

let rows: Map<string, Charity>;
let audit: { action: string; entityId?: string | null; details?: string | null }[];
let signedInAs: string | undefined;
let server: Server;

const deps: CharityOnboardingDeps = {
  isAdminAuthorized: (secret) => secret === ADMIN,
  getCharityById: async (id) => rows.get(id),
  getCharities: async () => [...rows.values()],
  updateCharityXHandle: async (id, twitterHandle, verified) => update(id, { twitterHandle, xHandleVerified: verified, payoutMethod: "twitter" }),
  updateCharityFields: async (id, fields) => update(id, fields),
  updateCharityStatus: async (id, status, verifiedAt) => update(id, verifiedAt ? { status, verifiedAt } : { status }),
  createAuditLog: async (log) => { audit.push(log); return log; },
  getMergedIntoId: async (id) => {
    const log = audit.find((l) => l.action === "CHARITY_MERGED" && l.entityId === id);
    return log ? JSON.parse(log.details!).mergedInto : undefined;
  },
  rateLimit: (_req, _res, next) => next(),
};

function update(id: string, fields: Partial<Charity>) {
  const row = rows.get(id);
  if (!row) return Promise.resolve(undefined);
  const next = { ...row, ...fields };
  rows.set(id, next);
  return Promise.resolve(next);
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  if (signedInAs) (req as any).user = { id: "u1", twitterUsername: signedInAs };
  next();
});
registerCharityOnboardingRoutes(app, deps);
server = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
after(() => server.close());

beforeEach(() => {
  rows = new Map([directoryJulianas(), julianasApplication()].map((c) => [c.id, c]));
  audit = [];
  signedInAs = undefined;
});

async function call(method: string, path: string, body?: unknown, secret?: string) {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(secret ? { "x-admin-secret": secret } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const edit = (body: unknown, secret: string | undefined = ADMIN, id = APPLICATION_ID) =>
  call("POST", `/api/admin/charities/${id}/edit`, body, secret);
const confirmX = (id = APPLICATION_ID) => call("POST", `/api/charities/${id}/confirm-x`);
const approve = (body: unknown = {}, id = APPLICATION_ID) => call("POST", `/api/admin/charities/${id}/approve`, body, ADMIN);

// ---- X confirmation ----

test("confirming X needs a signed-in X account", async () => {
  await edit({ twitterHandle: "julianasfarm" });
  const res = await confirmX();
  assert.equal(res.status, 401);
  assert.equal(rows.get(APPLICATION_ID)!.xHandleVerified, false);
});

test("a different signed-in X account is told which account is required, and nothing changes", async () => {
  await edit({ twitterHandle: "julianasfarm" });
  signedInAs = "someoneelse";
  const res = await confirmX();
  assert.equal(res.status, 403);
  assert.equal(res.body.signedInAs, "someoneelse");
  assert.equal(res.body.required, "julianasfarm");
  assert.match(res.body.error, /signed in as @someoneelse.*@julianasfarm/);
  assert.equal(rows.get(APPLICATION_ID)!.xHandleVerified, false);
  assert.equal(audit.filter((l) => l.action === "CHARITY_X_CONFIRMED").length, 0);
});

test("the matching X account (any case) confirms the handle", async () => {
  await edit({ twitterHandle: "julianasfarm" });
  signedInAs = "JulianasFarm";
  const res = await confirmX();
  assert.equal(res.status, 200);
  assert.equal(res.body.xHandleVerified, true);
  assert.equal(rows.get(APPLICATION_ID)!.xHandleVerified, true);
  assert.equal(rows.get(APPLICATION_ID)!.twitterHandle, "julianasfarm");
  assert.ok(audit.some((l) => l.action === "CHARITY_X_CONFIRMED" && l.entityId === APPLICATION_ID));
});

test("an invalid stored handle can't be confirmed, even by a matching-looking account", async () => {
  signedInAs = "julianasfarm";
  const res = await confirmX();
  assert.equal(res.status, 400);
  assert.match(res.body.error, /isn't a valid X handle/);
  assert.equal(rows.get(APPLICATION_ID)!.xHandleVerified, false);
});

test("a wallet-payout charity is not switched to X payout by confirming", async () => {
  rows.set("w", charity({ id: "w", twitterHandle: "walletorg", payoutMethod: "wallet", walletAddress: WALLET }));
  signedInAs = "walletorg";
  const res = await confirmX("w");
  assert.equal(res.status, 400);
  assert.equal(rows.get("w")!.payoutMethod, "wallet");
  assert.equal(rows.get("w")!.xHandleVerified, false);
});

// ---- Admin edit ----

test("admin edit requires the admin secret", async () => {
  assert.equal((await edit({ twitterHandle: "julianasfarm" }, "")).status, 401);
  assert.equal((await edit({ twitterHandle: "julianasfarm" }, "wrong")).status, 401);
  assert.equal(rows.get(APPLICATION_ID)!.twitterHandle, "julianasfarm.org");
});

test("admin edit validates the handle and the wallet", async () => {
  const site = await edit({ twitterHandle: "julianasfarm.org" });
  assert.equal(site.status, 400);
  assert.match(site.body.error, /looks like a website/);
  const wallet = await edit({ walletAddress: "not-a-wallet" });
  assert.equal(wallet.status, 400);
  assert.match(wallet.body.error, /valid Solana wallet/);
  assert.equal((await edit({})).status, 400);
  assert.equal((await edit({ twitterHandle: "julianasfarm" }, ADMIN, "missing")).status, 404);
  assert.equal(rows.get(APPLICATION_ID)!.twitterHandle, "julianasfarm.org");
});

test("admin edit saves a normalized handle and a valid wallet, with an audit entry", async () => {
  const res = await edit({ twitterHandle: "https://x.com/@julianasfarm", walletAddress: ` ${WALLET} ` });
  assert.equal(res.status, 200);
  const row = rows.get(APPLICATION_ID)!;
  assert.equal(row.twitterHandle, "julianasfarm");
  assert.equal(row.walletAddress, WALLET);
  assert.equal(row.payoutMethod, "twitter"); // payout method is not changed by an edit
  const log = audit.find((l) => l.action === "CHARITY_EDITED_BY_ADMIN");
  assert.ok(log);
  assert.deepEqual(JSON.parse(log.details!).changes.twitterHandle, { from: "julianasfarm.org", to: "julianasfarm" });
});

test("editing the handle resets X confirmation; an unchanged handle keeps it", async () => {
  await edit({ twitterHandle: "julianasfarm" });
  signedInAs = "julianasfarm";
  await confirmX();
  assert.equal(rows.get(APPLICATION_ID)!.xHandleVerified, true);

  await edit({ walletAddress: WALLET, twitterHandle: "@julianasfarm" });
  assert.equal(rows.get(APPLICATION_ID)!.xHandleVerified, true);

  await edit({ twitterHandle: "julianas_farm" });
  assert.equal(rows.get(APPLICATION_ID)!.xHandleVerified, false);
});

// ---- Approval merge ----

test("duplicates are found by EIN, X handle or website domain, only among approved charities", () => {
  const app = charity({ id: "a", registrationNumber: "12-3456789", twitterHandle: "@SomeOrg", website: "https://www.some.org/about" });
  const byEin = charity({ id: "ein", status: CHARITY_STATUS.APPROVED, registrationNumber: "123456789" });
  const byHandle = charity({ id: "x", status: CHARITY_STATUS.APPROVED, twitterHandle: "someorg" });
  const byDomain = charity({ id: "web", status: CHARITY_STATUS.APPROVED, website: "http://some.org" });
  const pending = charity({ id: "p", twitterHandle: "someorg" });
  const other = charity({ id: "o", status: CHARITY_STATUS.APPROVED, website: "https://other.org", twitterHandle: "other" });
  const found = findDuplicateCharities(app, [app, byEin, byHandle, byDomain, pending, other]);
  assert.deepEqual(found.map((d) => [d.id, d.reasons]), [["ein", ["EIN"]], ["x", ["X handle"]], ["web", ["website domain"]]]);
});

test("approval needs a valid X handle for X payout", async () => {
  const res = await approve({ mergeIntoId: "julianas-animal-sanctuary" });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /Edit/);
  assert.equal(rows.get("julianas-animal-sanctuary")!.email, null);
});

test("approving an application that duplicates a directory charity first shows the merge target", async () => {
  await edit({ twitterHandle: "julianasfarm" });
  const res = await approve();
  assert.equal(res.status, 409);
  assert.deepEqual(res.body.duplicates.map((d: { id: string }) => d.id), ["julianas-animal-sanctuary"]);
  assert.equal(rows.get(APPLICATION_ID)!.status, CHARITY_STATUS.EMAIL_VERIFIED);

  const preview = await call("GET", `/api/admin/charities/${APPLICATION_ID}/duplicates`, undefined, ADMIN);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.duplicates[0].name, "Juliana's Animal Sanctuary");
  assert.deepEqual(preview.body.duplicates[0].reasons, ["X handle", "website domain"]);
  assert.equal((await call("GET", `/api/admin/charities/${APPLICATION_ID}/duplicates`)).status, 401);
});

test("approval merges a confirmed application into the existing directory record, which becomes onboarded", async () => {
  await edit({ twitterHandle: "julianasfarm" });
  signedInAs = "julianasfarm";
  await confirmX();

  assert.equal((await approve({ mergeIntoId: "not-a-candidate" })).status, 400);
  const res = await approve({ mergeIntoId: "julianas-animal-sanctuary" });
  assert.equal(res.status, 200);
  assert.equal(res.body.charityId, "julianas-animal-sanctuary");

  const kept = rows.get("julianas-animal-sanctuary")!;
  assert.equal(kept.status, CHARITY_STATUS.APPROVED);
  assert.equal(kept.name, "Juliana's Animal Sanctuary"); // directory listing keeps its id and details
  assert.equal(kept.isFeatured, true);
  assert.equal(kept.twitterHandle, "julianasfarm");
  assert.equal(kept.xHandleVerified, true);
  assert.equal(kept.payoutMethod, "twitter");
  assert.equal(kept.email, "info@julianasanimalsanctuary.org");
  assert.ok(kept.emailVerifiedAt);
  assert.equal(kept.registrationNumber, "123456789");
  assert.equal(kept.everyOrgVerified, true);
  assert.equal(kept.everyOrgId, "eo-1");

  // The application is hidden, not left as a second listing
  assert.equal(rows.get(APPLICATION_ID)!.status, CHARITY_STATUS.MERGED);
  const approved = [...rows.values()].filter((c) => c.status === CHARITY_STATUS.APPROVED);
  assert.deepEqual(approved.map((c) => c.id), ["julianas-animal-sanctuary"]);
  assert.ok(audit.some((l) => l.action === "CHARITY_MERGED" && l.entityId === APPLICATION_ID));

  // Onboarded in the directory and selectable on the launch form, with no further admin step
  const listed = toPublicCharity(kept);
  assert.equal(listed.onboarded, true);
  assert.equal(isCharityOnboarded(listed), true);

  // The merged application's confirm link points to the kept record
  const status = await confirmX();
  assert.equal(status.status, 409);
  assert.equal(status.body.mergedInto, "julianas-animal-sanctuary");
});

test("a merge never copies an unconfirmed handle over as confirmed", async () => {
  await edit({ twitterHandle: "julianasfarm" });
  const res = await approve({ mergeIntoId: "julianas-animal-sanctuary" });
  assert.equal(res.status, 200);
  const kept = rows.get("julianas-animal-sanctuary")!;
  assert.equal(kept.xHandleVerified, false);
  assert.equal(isCharityOnboarded(kept), false);

  // The charity can still confirm on the kept record afterwards
  signedInAs = "julianasfarm";
  assert.equal((await confirmX("julianas-animal-sanctuary")).status, 200);
  assert.equal(isCharityOnboarded(rows.get("julianas-animal-sanctuary")!), true);
});

test("an approved application with a confirmed handle and no duplicate is onboarded on its own", async () => {
  rows.delete("julianas-animal-sanctuary");
  await edit({ twitterHandle: "julianasfarm" });
  signedInAs = "julianasfarm";
  await confirmX();
  const res = await approve();
  assert.equal(res.status, 200);
  const row = rows.get(APPLICATION_ID)!;
  assert.equal(row.status, CHARITY_STATUS.APPROVED);
  assert.equal(toPublicCharity(row).onboarded, true);
});

test("the admin can approve separately when the match is a different organisation", async () => {
  await edit({ twitterHandle: "julianasfarm" });
  const res = await approve({ keepSeparate: true });
  assert.equal(res.status, 200);
  assert.equal(rows.get(APPLICATION_ID)!.status, CHARITY_STATUS.APPROVED);
  assert.equal(rows.get("julianas-animal-sanctuary")!.email, null);
});

test("approval still needs a verified email", async () => {
  rows.set(APPLICATION_ID, { ...julianasApplication(), emailVerifiedAt: null });
  const res = await approve({ mergeIntoId: "julianas-animal-sanctuary" });
  assert.equal(res.status, 400);
  assert.equal(rows.get("julianas-animal-sanctuary")!.email, null);
});

// ---- Seeding never undoes a charity's own details ----

test("restarting does not overwrite the handle or payout of a charity that has claimed its listing", () => {
  const seed = { twitterHandle: "julianasfarm", payoutMethod: "twitter", countryCode: "CO", countryName: "Colombia" };
  assert.deepEqual(seedUpdateFor(directoryJulianas(), seed), seed);
  const claimed = { ...directoryJulianas(), emailVerifiedAt: new Date(), payoutMethod: "wallet", walletAddress: WALLET };
  assert.deepEqual(seedUpdateFor(claimed, seed), { countryCode: "CO", countryName: "Colombia" });
  const confirmed = { ...directoryJulianas(), xHandleVerified: true };
  assert.deepEqual(seedUpdateFor(confirmed, seed), { countryCode: "CO", countryName: "Colombia" });
});

// ---- Verification email ----

test("the verification email links X-payout charities to the confirm page", async () => {
  const { sendCharityVerificationEmail } = await import("../server/email-service");
  const { confirmXLink } = await import("../server/charity-verification");
  const sent: { html: string; text: string }[] = [];
  const client = { emails: { send: (async (payload: any) => { sent.push(payload); return { data: { id: "1" }, error: null }; }) as any } };
  const base = { charityName: "Juliana's", charityEmail: "info@example.org", verificationLink: "https://goodbags.tech/verify/email/t" };
  await sendCharityVerificationEmail({ ...base, confirmXLink: confirmXLink(APPLICATION_ID) }, client);
  await sendCharityVerificationEmail(base, client);
  const link = `https://goodbags.tech/charities/${APPLICATION_ID}/confirm-x`;
  assert.ok(sent[0].text.includes(link) && sent[0].html.includes(link));
  assert.ok(!sent[1].text.includes("confirm-x") && !sent[1].html.includes("confirm-x"));
});
