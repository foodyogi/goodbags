import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { CHARITY_STATUS, LAUNCH_REQUEST_STATUS, type Charity, type LaunchRequest } from "../shared/schema";
import { isCharityOnboarded } from "../shared/charities";
import { toPublicCharity } from "../shared/public";
import { SPLIT_COPY, splitLines } from "../shared/launch-split-copy";
import { effectiveSplitForNewLaunch, formatPercent } from "../shared/feeSplit";
import {
  LAUNCH_REQUEST_ROUTES,
  LAUNCH_REQUEST_TTL_MS,
  NO_CHARITY_EMAIL_MESSAGE,
  WALLET_REQUEST_LIMIT,
  claimLaunchRequest,
  hashSecret,
  registerLaunchRequestGuard,
  registerLaunchRequestRoutes,
  type ChangeNonprofitInfo,
  type LaunchRequestDeps,
} from "../server/launch-requests";
import { registerLaunchExclusionGuard } from "../server/launch-exclusion";
import { sendLaunchPermissionRequestEmail, type EmailClient } from "../server/email-service";

const CREATOR = "8UjmkVVLqBrrMsRkcBWQadQWCzWgWaHnxztwhJ1c8RTP";
const OTHER_WALLET = "3psK7Pga1yoEhiMVdEjHrpNvEZiLvHwytrntFqRwwsUr";
const CHARITY_WALLET = "5DQkgq56V81uRfzB4eDLNEQVDFrTRncS57YWa2fjBAGS";
const ADMIN = "test-admin-secret";

function charity(fields: Partial<Charity>): Charity {
  return {
    id: "id", name: "Charity", description: null, category: "animals", website: null, email: null,
    walletAddress: null, twitterHandle: null, xHandleVerified: false, payoutMethod: "twitter",
    status: CHARITY_STATUS.APPROVED, source: "manual", isDefault: false, isFeatured: false, logoUrl: null,
    createdBy: null, emailVerificationToken: null, emailVerifiedAt: null, walletVerificationNonce: null,
    walletVerifiedAt: null, verifiedAt: null, lastContactedAt: null, registrationNumber: null,
    submitterWallet: null, everyOrgId: null, everyOrgSlug: null, everyOrgVerified: false,
    everyOrgVerifiedAt: null, everyOrgName: null, everyOrgDescription: null, everyOrgWebsite: null,
    everyOrgLogoUrl: null, everyOrgIsDisbursable: false, changeId: null, countryCode: null,
    countryName: null, createdAt: new Date(0), updatedAt: new Date(0),
    ...fields,
  };
}

// A listed directory charity (not onboarded) with an email, one without, an onboarded one, and an excluded one
const listed = () => charity({ id: "happy-tails", name: "Happy Tails Rescue", email: "hello@happytails.org", twitterHandle: "happytails" });
const noEmail = () => charity({ id: "quiet-farm", name: "Quiet Farm Sanctuary" });
const onboarded = () => charity({ id: "food-yoga-international", name: "Food Yoga International", walletAddress: OTHER_WALLET, payoutMethod: "wallet", twitterHandle: "fflglobal", xHandleVerified: true });
const excluded = () => charity({ id: "aclu", name: "ACLU", status: CHARITY_STATUS.EXCLUDED });
const change: Record<string, ChangeNonprofitInfo> = {
  "chg-1": { id: "chg-1", name: "River Clean Alliance", email: "team@riverclean.org", category: "environment", hasSolanaWallet: false, website: "https://riverclean.org" },
  "chg-wallet": { id: "chg-wallet", name: "Has Wallet Org", email: "a@b.org", hasSolanaWallet: true },
  "chg-greenpeace": { id: "chg-greenpeace", name: "Greenpeace Fund", email: "x@gp.org", hasSolanaWallet: false },
};

let charities: Map<string, Charity>;
let requests: Map<string, LaunchRequest>;
let audit: { action: string; entityId?: string | null; details?: string | null }[];
let emails: { kind: string; to: string | null; link: string }[];
let emailWorks: boolean;
let clock: Date;
let signedInAs: string | undefined;
let launched: { route: string; body: any }[];
let testNumber = 0;

const deps: LaunchRequestDeps = {
  now: () => clock,
  rateLimit: (_req, _res, next) => next(),
  getCharityById: async (id) => charities.get(id),
  getCharityByChangeId: async (id) => [...charities.values()].find((c) => c.changeId === id),
  getChangeNonprofit: async (id) => change[id] ?? null,
  createCharity: async (c) => { const row = charity({ ...(c as Partial<Charity>), id: randomUUID() }); charities.set(row.id, row); return row; },
  updateCharityFields: async (id, fields) => { const row = charities.get(id); if (!row) return undefined; const next = { ...row, ...fields }; charities.set(id, next); return next; },
  createLaunchRequest: async (r) => {
    const row = { id: randomUUID(), createdAt: clock, updatedAt: clock, decidedAt: null, launchedAt: null, launchedMint: null, charityRecordId: null,
      confirmedRecipient: null, confirmedRecipientType: null, decisionNote: null, charityEmailSent: false, creatorLinkKeyHash: null,
      creatorXHandle: null, creatorEmail: null, description: null, imageUrl: null, charityEmail: null, ...r } as LaunchRequest;
    requests.set(row.id, row);
    return row;
  },
  getLaunchRequestById: async (id) => requests.get(id),
  getLaunchRequestByTokenHash: async (hash) => [...requests.values()].find((r) => r.approvalTokenHash === hash),
  findPendingLaunchRequest: async (q) => [...requests.values()].find((r) => r.status === "pending" && r.creatorWallet === q.creatorWallet && r.charitySource === q.charitySource && r.charityId === q.charityId && r.symbol === q.symbol),
  updateLaunchRequest: async (id, fromStatus, fields) => {
    const row = requests.get(id);
    if (!row || row.status !== fromStatus) return undefined;
    const next = { ...row, ...fields };
    requests.set(id, next);
    return next;
  },
  createAuditLog: async (log) => { audit.push(log); },
  sendPermissionEmail: async (r, link) => { emails.push({ kind: "permission", to: r.charityEmail, link }); return emailWorks ? { success: true } : { success: false, error: "Email service not configured" }; },
  sendDecisionEmail: async (r, link) => { emails.push({ kind: r.status, to: r.creatorEmail, link }); return { success: true }; },
  appUrl: "https://goodbags.tech",
  isAdminAuthorized: (secret) => secret === ADMIN,
  listLaunchRequests: async () => [...requests.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
};

// The app: exclusion guard, then the request routes and guard, then stand-ins for the real launch
// routes that apply the same onboarded rule (a non-onboarded charity is rejected)
const app = express();
app.use(express.json());
app.use((req, _res, next) => { if (signedInAs) (req as any).user = { twitterUsername: signedInAs }; next(); });
registerLaunchExclusionGuard(app, { getLocalCharity: async (id) => charities.get(id), getChangeNonprofit: async (id) => change[id] ?? null });
registerLaunchRequestRoutes(app, deps);
registerLaunchRequestGuard(app, deps);
for (const route of LAUNCH_REQUEST_ROUTES) {
  app.post(route, async (req, res) => {
    if (route !== "/api/tokens/launch-tx") {
      const c = req.body.charitySource === "local" ? charities.get(req.body.charityId) : undefined;
      if (req.body.charitySource === "local" && (!c || c.status !== CHARITY_STATUS.APPROVED || !isCharityOnboarded(c))) {
        return res.status(400).json({ success: false, error: "This charity hasn't completed onboarding on GoodBags yet, so a coin can't be launched for it." });
      }
    }
    if (route === "/api/tokens/launch" && res.locals.launchRequest && !(await claimLaunchRequest(deps, res.locals.launchRequest, req.body.mintAddress))) {
      return res.status(409).json({ success: false, error: "This launch request has already been used to launch a coin." });
    }
    launched.push({ route, body: { ...req.body } });
    res.json({ success: true, approved: !!res.locals.launchRequest });
  });
}
const server = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
after(() => server.close());

beforeEach(() => {
  charities = new Map([listed(), noEmail(), onboarded(), excluded()].map((c) => [c.id, c]));
  requests = new Map();
  audit = [];
  emails = [];
  emailWorks = true;
  // Each test starts after the previous one's per-wallet rate-limit window
  clock = new Date(Date.UTC(2026, 11, 1) + ++testNumber * 2 * 60 * 60 * 1000);
  signedInAs = undefined;
  launched = [];
});

async function call(method: string, path: string, body?: unknown, adminSecret?: string) {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(adminSecret ? { "x-admin-secret": adminSecret } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const coin = { name: "Happy Tails Coin", symbol: "tails", description: "For the dogs", imageUrl: "https://example.org/dog.png", initialBuyAmount: "0.5", donateCreatorPercent: 50 };
const requestBody = (overrides: Record<string, unknown> = {}) => ({ creatorWallet: CREATOR, creatorEmail: "creator@example.org", charitySource: "local", charityId: "happy-tails", ...coin, ...overrides });
const tokenFrom = (link: string) => new URL(link).searchParams.get("token")!;

async function createRequest(overrides: Record<string, unknown> = {}) {
  const res = await call("POST", "/api/launch-requests", requestBody(overrides));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const permission = emails.find((e) => e.kind === "permission");
  return { ...res.body, token: permission ? tokenFrom(permission.link) : undefined };
}

// ---- Creating a request ----

test("a request is saved with the coin details and emails the charity; nothing on-chain", async () => {
  const res = await createRequest();
  assert.equal(res.success, true);
  assert.equal(res.emailSent, true);
  assert.equal(res.charityEmailFound, true);
  assert.ok(res.creatorKey);
  const saved = requests.get(res.requestId)!;
  assert.equal(saved.status, LAUNCH_REQUEST_STATUS.PENDING);
  assert.equal(saved.symbol, "TAILS");
  assert.equal(saved.charityName, "Happy Tails Rescue");
  assert.equal(saved.charityEmail, "hello@happytails.org");
  assert.equal(saved.charityEmailSent, true);
  assert.equal(saved.expiresAt.getTime() - clock.getTime(), LAUNCH_REQUEST_TTL_MS);
  // Only hashes are stored
  assert.equal(saved.approvalTokenHash, hashSecret(res.token));
  assert.equal(saved.creatorKeyHash, hashSecret(res.creatorKey));
  assert.ok(!JSON.stringify(saved).includes(res.token));
  assert.deepEqual(emails.map((e) => [e.kind, e.to]), [["permission", "hello@happytails.org"]]);
  assert.deepEqual(launched, []);
});

test("the charity email comes from GoodBags' records, never from the client", async () => {
  await createRequest({ charityEmail: "attacker@example.org" });
  assert.deepEqual(emails.map((e) => e.to), ["hello@happytails.org"]);
});

test("a Change API nonprofit without a wallet can be requested, using Change's email", async () => {
  const res = await createRequest({ charitySource: "change", charityId: "chg-1" });
  assert.equal(requests.get(res.requestId)!.charityEmail, "team@riverclean.org");
});

test("with no charity email the request is saved and the creator is told plainly", async () => {
  const res = await call("POST", "/api/launch-requests", requestBody({ charityId: "quiet-farm" }));
  assert.equal(res.status, 200);
  assert.equal(res.body.charityEmailFound, false);
  assert.equal(res.body.emailSent, false);
  assert.equal(res.body.message, NO_CHARITY_EMAIL_MESSAGE);
  assert.match(res.body.message, /could not find an email address for this charity/);
  assert.equal(emails.length, 0);
});

test("when email can't be sent, the request is saved and the creator is told", async () => {
  emailWorks = false;
  const res = await call("POST", "/api/launch-requests", requestBody());
  assert.equal(res.status, 200);
  assert.equal(res.body.emailSent, false);
  assert.match(res.body.message, /couldn't send the email/);
  assert.equal(requests.get(res.body.requestId)!.charityEmailSent, false);
});

test("requests are validated", async () => {
  for (const [overrides, pattern] of [
    [{ creatorWallet: "nope" }, /valid Solana wallet/],
    [{ name: "" }, /Token name is required/],
    [{ symbol: "WAYTOOLONGSYMBOL" }, /10 characters/],
    [{ donateCreatorPercent: 30 }, /0, 25, 50, 75, or 100/],
    [{ creatorEmail: "not-an-email" }, /valid email/],
    [{ imageUrl: "not a url" }, /valid URL/],
  ] as const) {
    const res = await call("POST", "/api/launch-requests", requestBody(overrides));
    assert.equal(res.status, 400, JSON.stringify(overrides));
    assert.match(res.body.error, pattern);
  }
  assert.equal((await call("POST", "/api/launch-requests", requestBody({ charityId: "missing" }))).status, 404);
  assert.equal(requests.size, 0);
});

test("onboarded charities can't be requested: they launch directly", async () => {
  for (const overrides of [{ charityId: "food-yoga-international" }, { charitySource: "change", charityId: "chg-wallet" }]) {
    const res = await call("POST", "/api/launch-requests", requestBody(overrides));
    assert.equal(res.status, 400);
    assert.match(res.body.error, /already onboarded/);
  }
});

test("excluded organizations can't be requested", async () => {
  for (const overrides of [{ charityId: "aclu" }, { charitySource: "change", charityId: "chg-greenpeace" }]) {
    const res = await call("POST", "/api/launch-requests", requestBody(overrides));
    assert.equal(res.status, 400, JSON.stringify(overrides));
    assert.match(res.body.error, /does not list political advocacy organizations/);
  }
  assert.equal(requests.size, 0);
});

test("a duplicate pending request for the same charity, symbol and creator is blocked", async () => {
  await createRequest();
  const dup = await call("POST", "/api/launch-requests", requestBody({ symbol: "TAILS" }));
  assert.equal(dup.status, 409);
  assert.match(dup.body.error, /already have a pending request/);
  // A different symbol, or a different creator, is fine
  assert.equal((await call("POST", "/api/launch-requests", requestBody({ symbol: "TAIL2" }))).status, 200);
  assert.equal((await call("POST", "/api/launch-requests", requestBody({ creatorWallet: OTHER_WALLET }))).status, 200);
  // Once the first one has expired, the same request can be sent again
  clock = new Date(clock.getTime() + LAUNCH_REQUEST_TTL_MS + 1);
  assert.equal((await call("POST", "/api/launch-requests", requestBody())).status, 200);
});

test("requests are rate limited per wallet", async () => {
  for (let i = 0; i < WALLET_REQUEST_LIMIT; i++) {
    assert.equal((await call("POST", "/api/launch-requests", requestBody({ symbol: `RL${i}`, creatorWallet: CHARITY_WALLET }))).status, 200);
  }
  const limited = await call("POST", "/api/launch-requests", requestBody({ symbol: "RLX", creatorWallet: CHARITY_WALLET }));
  assert.equal(limited.status, 429);
  // Rejected requests don't count against the wallet
  assert.equal((await call("POST", "/api/launch-requests", requestBody({ symbol: "OK1" }))).status, 200);
});

test("request creation is rate limited per IP by the same limiter as other public routes", () => {
  const routes = readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8");
  assert.match(routes, /const launchRequestDeps = \{\n\s+rateLimit: rateLimitMiddleware\(5\),/);
  const module = readFileSync(new URL("../server/launch-requests.ts", import.meta.url), "utf8");
  assert.match(module, /app\.post\("\/api\/launch-requests", deps\.rateLimit,/);
});

// ---- The charity's review ----

test("the review shows the coin and exactly the launch form's split wording", async () => {
  const { token } = await createRequest();
  const res = await call("GET", `/api/launch-requests/review/details?token=${encodeURIComponent(token)}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.charityName, "Happy Tails Rescue");
  assert.equal(res.body.coin.symbol, "TAILS");
  assert.equal(res.body.handleOnFile, "happytails");
  const split = effectiveSplitForNewLaunch(50);
  assert.deepEqual(res.body.split, {
    intro: "Share of this coin's shared trading fees:",
    lines: [
      { label: "Charity", percent: formatPercent(split.charityPercent) },
      { label: "You (creator, including the 25% deployer share)", percent: formatPercent(split.creatorPercent) },
      { label: "FYI buyback (reserved, none executed yet)", percent: formatPercent(split.buybackPercent) },
    ],
    deployerNote: SPLIT_COPY.deployerNote,
  });
  assert.ok(!("creatorEmail" in res.body) && !("approvalTokenHash" in res.body));
  assert.equal((await call("GET", "/api/launch-requests/review/details?token=wrong-token-123456789012")).status, 404);
});

test("approving with a Solana wallet onboards the charity and notifies the creator", async () => {
  const { token, requestId } = await createRequest();
  assert.equal((await call("POST", "/api/launch-requests/review/approve", { token, recipientType: "wallet", walletAddress: "not-a-key" })).status, 400);
  const res = await call("POST", "/api/launch-requests/review/approve", { token, recipientType: "wallet", walletAddress: CHARITY_WALLET, note: "Thank you!" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const request = requests.get(requestId)!;
  assert.equal(request.status, LAUNCH_REQUEST_STATUS.APPROVED);
  assert.equal(request.confirmedRecipientType, "wallet");
  assert.equal(request.confirmedRecipient, CHARITY_WALLET);
  assert.equal(request.charityRecordId, "happy-tails");
  // The directory record is onboarded, so future creators can pick it without asking
  const record = charities.get("happy-tails")!;
  assert.equal(record.walletAddress, CHARITY_WALLET);
  assert.equal(record.payoutMethod, "wallet");
  assert.ok(record.emailVerifiedAt);
  assert.equal(toPublicCharity(record).onboarded, true);
  // The creator is emailed a launch link that works
  const notice = emails.find((e) => e.kind === "approved")!;
  assert.equal(notice.to, "creator@example.org");
  const link = new URL(notice.link);
  assert.equal(link.pathname, "/launch");
  const view = await call("GET", `/api/launch-requests/${link.searchParams.get("request")}?key=${encodeURIComponent(link.searchParams.get("key")!)}`);
  assert.equal(view.body.status, "approved");
  assert.equal(view.body.decisionNote, "Thank you!");
  assert.ok(audit.some((l) => l.action === "LAUNCH_REQUEST_APPROVED"));
});

test("approving with X needs the matching signed-in account; a mismatch changes nothing", async () => {
  const { token, requestId } = await createRequest();
  assert.equal((await call("POST", "/api/launch-requests/review/approve", { token, recipientType: "twitter" })).status, 401);

  signedInAs = "someoneelse";
  const mismatch = await call("POST", "/api/launch-requests/review/approve", { token, recipientType: "twitter" });
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.body.signedInAs, "someoneelse");
  assert.equal(mismatch.body.required, "happytails");
  assert.match(mismatch.body.error, /signed in as @someoneelse.*@happytails/);
  assert.equal(requests.get(requestId)!.status, LAUNCH_REQUEST_STATUS.PENDING);
  assert.equal(charities.get("happy-tails")!.xHandleVerified, false);

  signedInAs = "HappyTails";
  const ok = await call("POST", "/api/launch-requests/review/approve", { token, recipientType: "twitter" });
  assert.equal(ok.status, 200);
  assert.equal(requests.get(requestId)!.confirmedRecipient, "happytails");
  const record = charities.get("happy-tails")!;
  assert.equal(record.xHandleVerified, true);
  assert.equal(record.payoutMethod, "twitter");
  assert.equal(isCharityOnboarded(record), true);
});

test("a Change API nonprofit that approves gets its own onboarded directory record", async () => {
  const { token, requestId } = await createRequest({ charitySource: "change", charityId: "chg-1" });
  signedInAs = "rivercleanorg";
  const res = await call("POST", "/api/launch-requests/review/approve", { token, recipientType: "twitter" });
  assert.equal(res.status, 200);
  const record = [...charities.values()].find((c) => c.changeId === "chg-1")!;
  assert.equal(record.name, "River Clean Alliance");
  assert.equal(record.status, CHARITY_STATUS.APPROVED);
  assert.equal(record.twitterHandle, "rivercleanorg");
  assert.equal(record.email, "team@riverclean.org");
  assert.equal(isCharityOnboarded(record), true);
  assert.equal(requests.get(requestId)!.charityRecordId, record.id);
});

test("declining records the note and notifies the creator", async () => {
  const { token, requestId } = await createRequest();
  const res = await call("POST", "/api/launch-requests/review/decline", { token, note: "We don't do crypto" });
  assert.equal(res.status, 200);
  assert.equal(requests.get(requestId)!.status, LAUNCH_REQUEST_STATUS.DECLINED);
  assert.equal(requests.get(requestId)!.decisionNote, "We don't do crypto");
  assert.deepEqual(emails.filter((e) => e.kind === "declined").map((e) => e.to), ["creator@example.org"]);
  assert.equal(isCharityOnboarded(charities.get("happy-tails")!), false);
});

test("expired and already-used tokens are rejected", async () => {
  const first = await createRequest();
  assert.equal((await call("POST", "/api/launch-requests/review/decline", { token: first.token })).status, 200);
  const reused = await call("POST", "/api/launch-requests/review/approve", { token: first.token, recipientType: "wallet", walletAddress: CHARITY_WALLET });
  assert.equal(reused.status, 409);
  assert.equal(charities.get("happy-tails")!.walletAddress, null);

  emails = [];
  const second = await createRequest({ symbol: "LATE" });
  clock = new Date(clock.getTime() + LAUNCH_REQUEST_TTL_MS);
  const late = await call("POST", "/api/launch-requests/review/approve", { token: second.token, recipientType: "wallet", walletAddress: CHARITY_WALLET });
  assert.equal(late.status, 410);
  assert.match(late.body.error, /expired/);
  assert.equal(charities.get("happy-tails")!.walletAddress, null);
});

// ---- Launching ----

async function approvedRequest() {
  const created = await createRequest();
  await call("POST", "/api/launch-requests/review/approve", { token: created.token, recipientType: "wallet", walletAddress: CHARITY_WALLET });
  return created;
}

test("the server rejects a launch for a non-onboarded charity without an approved request", async () => {
  for (const route of ["/api/tokens/prepare", "/api/tokens/config", "/api/tokens/launch"]) {
    const res = await call("POST", route, { ...coin, creatorWallet: CREATOR, charityId: "happy-tails", charitySource: "local" });
    assert.equal(res.status, 400, route);
    assert.match(res.body.error, /hasn't completed onboarding/);
  }
  // A pending request isn't enough
  const pending = await createRequest();
  const res = await call("POST", "/api/tokens/prepare", { creatorWallet: CREATOR, launchRequestId: pending.requestId, creatorKey: pending.creatorKey });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /is pending/);
  assert.deepEqual(launched, []);
});

test("a launch from a request uses the stored charity, recipient and coin, never the client's", async () => {
  const { requestId, creatorKey } = await approvedRequest();
  const forged = {
    creatorWallet: CREATOR, launchRequestId: requestId, creatorKey,
    charityId: "food-yoga-international", charitySource: "change", charitySolanaAddress: OTHER_WALLET,
    name: "Other Coin", symbol: "OTHER", initialBuyAmount: "99", donateCreatorPercent: 0, initialBuyAmountSol: "99",
  };
  for (const route of LAUNCH_REQUEST_ROUTES) {
    const res = await call("POST", route, { ...forged, mintAddress: "MintFromRequest111" });
    assert.equal(res.status, 200, `${route}: ${JSON.stringify(res.body)}`);
  }
  for (const { route, body } of launched) {
    assert.equal(body.charityId, "happy-tails", route);
    assert.equal(body.charitySource, "local", route);
    assert.equal(body.charitySolanaAddress, null, route);
    assert.equal(body.name, "Happy Tails Coin", route);
    assert.equal(body.symbol, "TAILS", route);
    assert.equal(body.initialBuyAmount, "0.5", route);
    assert.equal(body.donateCreatorPercent, 50, route);
  }
  assert.equal(launched.find((l) => l.route === "/api/tokens/launch-tx")!.body.initialBuyAmountSol, "0.5");
  // The charity record the fee config is built from pays the wallet the charity confirmed
  assert.equal(charities.get("happy-tails")!.walletAddress, CHARITY_WALLET);
  const request = requests.get(requestId)!;
  assert.equal(request.status, LAUNCH_REQUEST_STATUS.LAUNCHED);
  assert.equal(request.launchedMint, "MintFromRequest111");
});

test("a request can't be reused after launch, or used by another wallet or without the key", async () => {
  const { requestId, creatorKey } = await approvedRequest();
  const body = { creatorWallet: CREATOR, launchRequestId: requestId, creatorKey, mintAddress: "Mint1" };
  assert.equal((await call("POST", "/api/tokens/launch", { ...body, creatorWallet: OTHER_WALLET })).status, 403);
  assert.equal((await call("POST", "/api/tokens/launch", { ...body, creatorKey: "wrong" })).status, 404);
  assert.equal((await call("POST", "/api/tokens/launch", body)).status, 200);
  const again = await call("POST", "/api/tokens/launch", { ...body, mintAddress: "Mint2" });
  assert.equal(again.status, 400);
  assert.match(again.body.error, /already been used/);
  assert.equal((await call("POST", "/api/tokens/prepare", body)).status, 400);
  assert.equal(launched.filter((l) => l.route === "/api/tokens/launch").length, 1);
});

test("an approved request expires 14 days after it was sent", async () => {
  const { requestId, creatorKey } = await approvedRequest();
  clock = new Date(clock.getTime() + LAUNCH_REQUEST_TTL_MS);
  const res = await call("POST", "/api/tokens/prepare", { creatorWallet: CREATOR, launchRequestId: requestId, creatorKey });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /expired/);
});

test("a launch is refused if the charity's payout changed after it approved", async () => {
  const { requestId, creatorKey } = await approvedRequest();
  charities.set("happy-tails", { ...charities.get("happy-tails")!, walletAddress: OTHER_WALLET });
  const res = await call("POST", "/api/tokens/config", { creatorWallet: CREATOR, launchRequestId: requestId, creatorKey });
  assert.equal(res.status, 409);
  assert.equal(requests.get(requestId)!.status, LAUNCH_REQUEST_STATUS.APPROVED);
});

test("onboarded charities still launch exactly as before (no request, body untouched)", async () => {
  const body = { ...coin, creatorWallet: CREATOR, charityId: "food-yoga-international", charitySource: "local", donateCreatorPercent: 25 };
  for (const route of LAUNCH_REQUEST_ROUTES) {
    const res = await call("POST", route, body);
    assert.equal(res.status, 200, route);
    assert.equal(res.body.approved, false);
  }
  assert.deepEqual(launched.map((l) => l.body), LAUNCH_REQUEST_ROUTES.map(() => body));
});

test("the exclusion check still runs in front of everything", async () => {
  const res = await call("POST", "/api/tokens/prepare", { creatorWallet: CREATOR, charityId: "aclu", charitySource: "local", launchRequestId: "x", creatorKey: "y" });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /does not list political advocacy organizations/);
  const routes = readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8");
  const exclusion = routes.indexOf("registerLaunchExclusionGuard(app,");
  const guard = routes.indexOf("registerLaunchRequestGuard(app,");
  assert.ok(exclusion > 0 && guard > exclusion, "exclusion guard first, then the request guard");
  assert.ok(routes.indexOf('app.post("/api/tokens/prepare"') > guard, "both before the launch routes");
});

test("the real launch route claims the request before saving the coin, which starts endorsed", () => {
  const routes = readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8");
  const launch = routes.slice(routes.indexOf('app.post("/api/tokens/launch", rateLimitMiddleware'));
  const claim = launch.indexOf("claimLaunchRequest(launchRequestDeps, launchRequest, mintAddress)");
  assert.ok(claim > 0 && claim < launch.indexOf("storage.createLaunchedToken("));
  assert.match(launch, /charityApprovalStatus: launchRequest \? TOKEN_APPROVAL_STATUS\.APPROVED :/);
  assert.match(launch, /action: "TOKEN_APPROVED_BY_CHARITY"/);
  assert.match(launch, /if \(!isTestLaunch && charityInfo\.email && !launchRequest\)/);
});

// ---- Creator's list ----

test("the creator's list needs their key; others see nothing", async () => {
  const { requestId, creatorKey } = await createRequest();
  const mine = await call("POST", "/api/launch-requests/mine", { items: [{ id: requestId, key: creatorKey }, { id: requestId, key: "guess" }] });
  assert.equal(mine.body.requests.length, 1);
  assert.equal(mine.body.requests[0].status, "pending");
  assert.ok(!("creatorKeyHash" in mine.body.requests[0]));
  assert.equal((await call("GET", `/api/launch-requests/${requestId}?key=guess`)).status, 404);
});

// ---- Email ----

test("the permission email quotes the launch form's split and escapes the creator's text", async () => {
  const sent: { html: string; text: string; to: string }[] = [];
  const client: EmailClient = { emails: { send: (async (p: any) => { sent.push(p); return { data: { id: "1" }, error: null }; }) as any } };
  const result = await sendLaunchPermissionRequestEmail({
    charityName: "Happy Tails", charityEmail: "hello@happytails.org", creatorWallet: CREATOR, creatorXHandle: "maker",
    coin: { name: "<b>Tails</b>", symbol: "TAILS", description: null, imageUrl: null, initialBuyAmount: "0.5" },
    splitLines: splitLines(50), splitIntro: SPLIT_COPY.intro, deployerNote: SPLIT_COPY.deployerNote,
    reviewLink: "https://goodbags.tech/charity-portal/request?token=abc", expiresAt: new Date("2026-12-15T12:00:00Z"),
  }, client);
  assert.deepEqual(result, { success: true });
  assert.equal(sent[0].to, "hello@happytails.org");
  for (const line of splitLines(50)) assert.ok(sent[0].text.includes(`${line.label}: ${line.percent}`));
  assert.ok(sent[0].text.includes(SPLIT_COPY.intro) && sent[0].text.includes(SPLIT_COPY.deployerNote));
  assert.ok(sent[0].html.includes("https://goodbags.tech/charity-portal/request?token=abc"));
  assert.ok(!sent[0].html.includes("<b>Tails</b>"));

  const savedKey = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  const missing = await sendLaunchPermissionRequestEmail({ ...({} as any), charityName: "x", charityEmail: "x@y.org", splitLines: [], coin: {} as any, expiresAt: new Date() });
  assert.equal(missing.success, false);
  if (savedKey) process.env.RESEND_API_KEY = savedKey;
});

test("the launch form shows its split from the same shared wording", () => {
  const form = readFileSync(new URL("../client/src/components/token-launch-form.tsx", import.meta.url), "utf8");
  for (const key of ["intro", "charity", "creator", "buyback", "deployerNote"]) assert.ok(form.includes(`{SPLIT_COPY.${key}}`), key);
});

// ---- Admin: unstick requests the charity was never emailed ----

const sendEmail = (id: string, body: unknown, secret: string | undefined = ADMIN) =>
  call("POST", `/api/admin/launch-requests/${id}/send-email`, body, secret);

test("admins list launch requests with status, charity, coin, creator, date and email state", async () => {
  const stuck = await call("POST", "/api/launch-requests", requestBody({ charityId: "quiet-farm" }));
  assert.equal((await call("GET", "/api/admin/launch-requests")).status, 401);
  assert.equal((await call("GET", "/api/admin/launch-requests", undefined, "wrong")).status, 401);
  const res = await call("GET", "/api/admin/launch-requests", undefined, ADMIN);
  assert.equal(res.status, 200);
  const [row] = res.body.requests;
  assert.equal(row.id, stuck.body.requestId);
  assert.equal(row.status, "pending");
  assert.equal(row.charityName, "Quiet Farm Sanctuary");
  assert.equal(row.coinName, "Happy Tails Coin");
  assert.equal(row.coinSymbol, "TAILS");
  assert.equal(row.creatorWallet, CREATOR);
  assert.equal(row.charityEmailSent, false);
  assert.ok(row.createdAt);
  assert.ok(!("approvalTokenHash" in row) && !("creatorKeyHash" in row));
});

test("sending the approval email needs the admin secret and a valid email", async () => {
  const { body } = await call("POST", "/api/launch-requests", requestBody({ charityId: "quiet-farm" }));
  assert.equal((await sendEmail(body.requestId, { email: "farm@quietfarm.org" }, "")).status, 401);
  assert.equal((await sendEmail(body.requestId, { email: "farm@quietfarm.org" }, "wrong")).status, 401);
  const bad = await sendEmail(body.requestId, { email: "not-an-email" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /valid email/);
  assert.equal((await sendEmail("missing", { email: "farm@quietfarm.org" })).status, 404);
  assert.equal(emails.length, 0);
  assert.equal(requests.get(body.requestId)!.charityEmail, null);
  assert.ok(!audit.some((l) => l.action === "LAUNCH_REQUEST_EMAIL_SENT_BY_ADMIN"));
});

test("sending rotates the token so the old link stops working, records the email and writes an audit entry", async () => {
  const created = await createRequest(); // emailed to hello@happytails.org
  const oldToken = created.token;
  emailWorks = false; // first admin send fails
  const failed = await sendEmail(created.requestId, { email: "director@happytails.org" });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.emailSent, false);
  emailWorks = true;
  const res = await sendEmail(created.requestId, { email: "director@happytails.org" });
  assert.equal(res.body.emailSent, true);

  const request = requests.get(created.requestId)!;
  assert.equal(request.charityEmail, "director@happytails.org");
  assert.equal(request.charityEmailSent, true);
  const newToken = tokenFrom(emails[emails.length - 1].link);
  assert.equal(emails[emails.length - 1].to, "director@happytails.org");
  assert.equal(request.approvalTokenHash, hashSecret(newToken));
  // Every earlier link is dead; the newest works
  for (const token of [oldToken, tokenFrom(emails[1].link)]) {
    assert.equal((await call("GET", `/api/launch-requests/review/details?token=${encodeURIComponent(token)}`)).status, 404);
    assert.equal((await call("POST", "/api/launch-requests/review/decline", { token })).status, 404);
  }
  assert.equal((await call("GET", `/api/launch-requests/review/details?token=${encodeURIComponent(newToken)}`)).status, 200);
  // One audit entry per send, including the failed one
  const sends = audit.filter((l) => l.action === "LAUNCH_REQUEST_EMAIL_SENT_BY_ADMIN" && l.entityId === created.requestId);
  assert.deepEqual(sends.map((l) => JSON.parse(l.details!).sent), [false, true]);
  assert.equal(JSON.parse(sends[1].details!).to, "director@happytails.org");
});

test("the admin can save the contact email on a local charity record, never overwriting another address", async () => {
  const farm = await call("POST", "/api/launch-requests", requestBody({ charityId: "quiet-farm" }));
  const saved = await sendEmail(farm.body.requestId, { email: "farm@quietfarm.org", saveToCharity: true });
  assert.equal(saved.body.charityEmailSaved, true);
  assert.equal(charities.get("quiet-farm")!.email, "farm@quietfarm.org");
  assert.equal(charities.get("quiet-farm")!.emailVerifiedAt, null); // saved, not verified
  // The next request for it reaches the charity automatically
  emails = [];
  const next = await call("POST", "/api/launch-requests", requestBody({ charityId: "quiet-farm", symbol: "FARM2" }));
  assert.equal(next.body.emailSent, true);
  assert.deepEqual(emails.map((e) => e.to), ["farm@quietfarm.org"]);

  const tails = await createRequest({ symbol: "TAIL3" });
  const kept = await sendEmail(tails.requestId, { email: "someone@else.org", saveToCharity: true });
  assert.equal(kept.body.charityEmailSaved, false);
  assert.match(kept.body.charityEmailNote, /already has hello@happytails.org/);
  assert.equal(charities.get("happy-tails")!.email, "hello@happytails.org");

  const river = await createRequest({ charitySource: "change", charityId: "chg-1" });
  const change = await sendEmail(river.requestId, { email: "ops@riverclean.org", saveToCharity: true });
  assert.equal(change.body.charityEmailSaved, false);
});

test("only pending requests can be emailed", async () => {
  const created = await createRequest();
  await call("POST", "/api/launch-requests/review/decline", { token: created.token });
  const res = await sendEmail(created.requestId, { email: "director@happytails.org" });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /declined/);
  const expiring = await createRequest({ symbol: "OLD" });
  clock = new Date(clock.getTime() + LAUNCH_REQUEST_TTL_MS);
  assert.equal((await sendEmail(expiring.requestId, { email: "director@happytails.org" })).status, 400);
});

test("creators can never set the charity's email", async () => {
  // Not on a request (covered above for creation), not through the admin route, not on approval
  const farm = await call("POST", "/api/launch-requests", requestBody({ charityId: "quiet-farm", charityEmail: "creator@evil.org" }));
  assert.equal(requests.get(farm.body.requestId)!.charityEmail, null);
  assert.equal((await sendEmail(farm.body.requestId, { email: "creator@evil.org", saveToCharity: true }, "")).status, 401);
  assert.equal(charities.get("quiet-farm")!.email, null);

  const created = await createRequest({ symbol: "SAFE" });
  await call("POST", "/api/launch-requests/review/approve", {
    token: created.token, recipientType: "wallet", walletAddress: CHARITY_WALLET, email: "creator@evil.org", charityEmail: "creator@evil.org",
  });
  assert.equal(charities.get("happy-tails")!.email, "hello@happytails.org");
});

test("approval verifies only the address the link was sent to", async () => {
  const created = await createRequest({ symbol: "VER" });
  await sendEmail(created.requestId, { email: "director@happytails.org" }); // record keeps hello@
  const token = tokenFrom(emails[emails.length - 1].link);
  await call("POST", "/api/launch-requests/review/approve", { token, recipientType: "wallet", walletAddress: CHARITY_WALLET });
  const record = charities.get("happy-tails")!;
  assert.equal(record.email, "hello@happytails.org");
  assert.equal(record.emailVerifiedAt, null); // the link went to a different address
  assert.equal(isCharityOnboarded(record), true);
});
