import type { Express, RequestHandler } from "express";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { z } from "zod";
import {
  CHARITY_STATUS,
  LAUNCH_REQUEST_STATUS,
  type Charity,
  type InsertAuditLog,
  type InsertCharity,
  type InsertLaunchRequest,
  type LaunchRequest,
} from "@shared/schema";
import { isCharityOnboarded } from "@shared/charities";
import { isExcludedOrganization } from "@shared/excluded-organizations";
import { isValidSolanaPublicKey } from "@shared/solana";
import { normalizeXHandle, sameXHandle } from "@shared/x-handle";
import { DONATION_TIERS, type DonationTier } from "@shared/feeSplit";
import { SPLIT_COPY, splitLines } from "@shared/launch-split-copy";

/**
 * Launch requests: permission from a charity BEFORE a coin is launched for it.
 *
 * A creator who picks a charity that hasn't onboarded fills in the coin and sends a request
 * (POST /api/launch-requests). Nothing happens on-chain. The charity gets an email with a secure link
 * (only its hash is stored) to /charity-portal/request, where it approves (confirming a Solana wallet,
 * or an X account it signs in with) or declines. Approval onboards the charity record, so later
 * creators can pick it without asking again. The creator then launches from the request.
 *
 * The launch guard (registerLaunchRequestGuard) runs in front of the launch routes: a launch that
 * names a request must come from that request's creator wallet and key, while it is approved,
 * unexpired and unused. The guard replaces the charity and coin details with the request's, so the
 * fee recipient is the one the charity confirmed, never anything the client sends. A launch without
 * a request goes through unchanged, and the launch routes still reject non-onboarded charities.
 */

export const LAUNCH_REQUEST_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const WALLET_REQUEST_LIMIT = 5; // per creator wallet
export const WALLET_REQUEST_WINDOW_MS = 60 * 60 * 1000;
// Routes that take a launch request; the guard runs before each of them
export const LAUNCH_REQUEST_ROUTES = ["/api/tokens/prepare", "/api/tokens/config", "/api/tokens/launch-tx", "/api/tokens/launch"];

export const NO_CHARITY_EMAIL_MESSAGE =
  "Your request is saved, but GoodBags could not find an email address for this charity, so we couldn't send it. Invite the charity to register, and it can then be selected directly.";
export const EMAIL_NOT_SENT_MESSAGE =
  "Your request is saved, but we couldn't send the email to the charity right now.";

export interface ChangeNonprofitInfo {
  id: string;
  name: string;
  ein?: string | null;
  mission?: string | null;
  website?: string | null;
  email?: string | null;
  category?: string | null;
  hasSolanaWallet: boolean;
}

export type RecipientChoice = { type: "wallet"; value: string } | { type: "twitter"; value: string };

export interface LaunchRequestDeps {
  now?: () => Date;
  rateLimit: RequestHandler;
  // Charities
  getCharityById: (id: string) => Promise<Charity | undefined>;
  getCharityByChangeId: (changeId: string) => Promise<Charity | undefined>;
  getChangeNonprofit: (id: string) => Promise<ChangeNonprofitInfo | null>;
  createCharity: (charity: InsertCharity) => Promise<Charity>;
  updateCharityFields: (id: string, fields: Partial<Charity>) => Promise<Charity | undefined>;
  // Requests
  createLaunchRequest: (request: InsertLaunchRequest) => Promise<LaunchRequest>;
  getLaunchRequestById: (id: string) => Promise<LaunchRequest | undefined>;
  getLaunchRequestByTokenHash: (hash: string) => Promise<LaunchRequest | undefined>;
  findPendingLaunchRequest: (q: { creatorWallet: string; charitySource: string; charityId: string; symbol: string }) => Promise<LaunchRequest | undefined>;
  // Changes a request only if it still has fromStatus (so a decision or launch can't happen twice)
  updateLaunchRequest: (id: string, fromStatus: string, fields: Partial<LaunchRequest>) => Promise<LaunchRequest | undefined>;
  createAuditLog: (log: InsertAuditLog) => Promise<unknown>;
  // Email (return success false when not sent; never throw)
  sendPermissionEmail: (request: LaunchRequest, reviewLink: string) => Promise<{ success: boolean; error?: string }>;
  sendDecisionEmail: (request: LaunchRequest, launchLink: string) => Promise<{ success: boolean; error?: string }>;
  appUrl?: string;
  // Admin: unstick requests the charity was never emailed (no address on file, or the send failed)
  isAdminAuthorized: (secret: string | undefined) => boolean;
  listLaunchRequests: () => Promise<LaunchRequest[]>;
}

export const hashSecret = (value: string) => createHash("sha256").update(value).digest("hex");
const newSecret = () => randomBytes(32).toString("base64url");

function secretMatches(secret: unknown, hash: string | null | undefined): boolean {
  if (typeof secret !== "string" || !secret || !hash) return false;
  const a = Buffer.from(hashSecret(secret));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

// The creator's key from the browser, or the one in their emailed launch link
const isCreator = (key: unknown, request: Pick<LaunchRequest, "creatorKeyHash" | "creatorLinkKeyHash">) =>
  secretMatches(key, request.creatorKeyHash) || secretMatches(key, request.creatorLinkKeyHash);

/** pending or approved past its 14 days counts as expired */
export function effectiveStatus(request: Pick<LaunchRequest, "status" | "expiresAt">, now: Date): string {
  const open = request.status === LAUNCH_REQUEST_STATUS.PENDING || request.status === LAUNCH_REQUEST_STATUS.APPROVED;
  return open && request.expiresAt.getTime() <= now.getTime() ? LAUNCH_REQUEST_STATUS.EXPIRED : request.status;
}

/** Where a local charity record's fee share goes, the same way the launch routes decide it */
export function charityRecipient(charity: Pick<Charity, "payoutMethod" | "twitterHandle" | "xHandleVerified" | "walletAddress">): RecipientChoice | null {
  if (charity.payoutMethod === "twitter" && charity.twitterHandle && charity.xHandleVerified === true) {
    return { type: "twitter", value: charity.twitterHandle };
  }
  if (charity.walletAddress && isValidSolanaPublicKey(charity.walletAddress)) return { type: "wallet", value: charity.walletAddress };
  return null;
}

function sameRecipient(a: RecipientChoice | null, b: RecipientChoice | null): boolean {
  if (!a || !b || a.type !== b.type) return false;
  return a.type === "twitter" ? sameXHandle(a.value, b.value) : a.value === b.value;
}

const createSchema = z.object({
  creatorWallet: z.string().refine(isValidSolanaPublicKey, "Connect a valid Solana wallet"),
  creatorEmail: z.string().trim().email("Enter a valid email address, or leave it empty").max(200).optional().or(z.literal("")),
  charitySource: z.enum(["local", "change"]),
  charityId: z.string().min(1, "Please select a charity").max(200),
  name: z.string().trim().min(1, "Token name is required").max(32, "Token name must be 32 characters or less"),
  symbol: z.string().trim().min(1, "Symbol is required").max(10, "Symbol must be 10 characters or less").transform((s) => s.toUpperCase()),
  description: z.string().max(500, "Description must be 500 characters or less").optional().nullable(),
  imageUrl: z.string().url("Must be a valid URL").optional().nullable().or(z.literal("")),
  initialBuyAmount: z.string().refine((v) => { const n = parseFloat(v); return !isNaN(n) && n >= 0; }, "Initial buy amount must be a valid number"),
  donateCreatorPercent: z.number().refine((n) => (DONATION_TIERS as readonly number[]).includes(n), "donateCreatorPercent must be 0, 25, 50, 75, or 100"),
});

const isExcludedRecord = (c: Charity) => c.status === CHARITY_STATUS.EXCLUDED || isExcludedOrganization(c);
const EXCLUDED_REQUEST_MESSAGE =
  "GoodBags does not list political advocacy organizations, so a coin can't be requested or launched for this organization.";

function handleOnFile(charity: Charity | undefined): string | null {
  const handle = charity?.twitterHandle ? normalizeXHandle(charity.twitterHandle) : null;
  return handle?.ok ? handle.handle : null;
}

/** The coin and charity, as the charity sees them on the review page */
function reviewView(request: LaunchRequest, now: Date, charity: Charity | undefined) {
  return {
    id: request.id,
    status: effectiveStatus(request, now),
    charityName: request.charityName,
    creatorWallet: request.creatorWallet,
    creatorXHandle: request.creatorXHandle,
    coin: {
      name: request.name,
      symbol: request.symbol,
      description: request.description,
      imageUrl: request.imageUrl,
      initialBuyAmount: request.initialBuyAmount,
      donateCreatorPercent: request.donateCreatorPercent,
    },
    split: { intro: SPLIT_COPY.intro, lines: splitLines(request.donateCreatorPercent as DonationTier), deployerNote: SPLIT_COPY.deployerNote },
    // An X handle on file must be the account the charity signs in with
    handleOnFile: handleOnFile(charity),
    // A charity that onboarded meanwhile approves with its current payout
    currentRecipient: charity && isCharityOnboarded(charity) ? charityRecipient(charity) : null,
    expiresAt: request.expiresAt,
    decisionNote: request.decisionNote,
  };
}

/** The request as its creator sees it (needs the creator key) */
function creatorView(request: LaunchRequest, now: Date) {
  return {
    id: request.id,
    status: effectiveStatus(request, now),
    charitySource: request.charitySource,
    charityId: request.charityId,
    charityRecordId: request.charityRecordId,
    charityName: request.charityName,
    creatorWallet: request.creatorWallet,
    coin: {
      name: request.name,
      symbol: request.symbol,
      description: request.description,
      imageUrl: request.imageUrl,
      initialBuyAmount: request.initialBuyAmount,
      donateCreatorPercent: request.donateCreatorPercent,
    },
    confirmedRecipientType: request.confirmedRecipientType,
    confirmedRecipient: request.confirmedRecipient,
    decisionNote: request.decisionNote,
    charityEmailSent: request.charityEmailSent,
    launchedMint: request.launchedMint,
    expiresAt: request.expiresAt,
    createdAt: request.createdAt,
  };
}

export function registerLaunchRequestRoutes(app: Express, deps: LaunchRequestDeps): void {
  const now = () => deps.now?.() ?? new Date();
  const appUrl = () => deps.appUrl ?? process.env.APP_URL ?? "https://goodbags.tech";
  const walletWindow = new Map<string, number[]>();

  // The charity's review link (the token is only ever emailed)
  const reviewLink = (token: string) => `${appUrl()}/charity-portal/request?token=${encodeURIComponent(token)}`;
  const launchLink = (request: LaunchRequest, creatorKey: string) =>
    `${appUrl()}/launch?request=${encodeURIComponent(request.id)}&key=${encodeURIComponent(creatorKey)}`;

  // ---- Creator: send a request ----
  app.post("/api/launch-requests", deps.rateLimit, async (req, res) => {
    try {
      const parsed = createSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error.errors.map((e) => e.message).join(", ") });
      }
      const input = parsed.data;

      // Per wallet, on top of the per-IP limit
      const t = now().getTime();
      const recent = (walletWindow.get(input.creatorWallet) ?? []).filter((at) => t - at < WALLET_REQUEST_WINDOW_MS);
      if (recent.length >= WALLET_REQUEST_LIMIT) {
        return res.status(429).json({ success: false, error: "You've sent several requests recently. Please try again later." });
      }

      // The charity, from GoodBags' own records or the Change API: never from the client
      let charityName: string;
      let charityEmail: string | null;
      if (input.charitySource === "local") {
        const charity = await deps.getCharityById(input.charityId);
        if (!charity || charity.status !== CHARITY_STATUS.APPROVED) {
          if (charity && isExcludedRecord(charity)) return res.status(400).json({ success: false, error: EXCLUDED_REQUEST_MESSAGE });
          return res.status(404).json({ success: false, error: "Charity not found" });
        }
        if (isExcludedRecord(charity)) return res.status(400).json({ success: false, error: EXCLUDED_REQUEST_MESSAGE });
        if (isCharityOnboarded(charity)) {
          return res.status(400).json({ success: false, error: "This charity is already onboarded, so you can launch for it directly." });
        }
        charityName = charity.name;
        charityEmail = charity.email;
      } else {
        const nonprofit = await deps.getChangeNonprofit(input.charityId);
        if (!nonprofit) return res.status(404).json({ success: false, error: "Charity not found" });
        if (isExcludedOrganization(nonprofit)) return res.status(400).json({ success: false, error: EXCLUDED_REQUEST_MESSAGE });
        const local = await deps.getCharityByChangeId(nonprofit.id);
        if (nonprofit.hasSolanaWallet || (local && isCharityOnboarded(local))) {
          return res.status(400).json({ success: false, error: "This charity is already onboarded, so you can launch for it directly." });
        }
        charityName = nonprofit.name;
        charityEmail = nonprofit.email ?? null;
      }

      const duplicate = await deps.findPendingLaunchRequest({
        creatorWallet: input.creatorWallet,
        charitySource: input.charitySource,
        charityId: input.charityId,
        symbol: input.symbol,
      });
      if (duplicate && effectiveStatus(duplicate, now()) === LAUNCH_REQUEST_STATUS.PENDING) {
        return res.status(409).json({ success: false, error: `You already have a pending request for ${input.symbol} with this charity.` });
      }

      recent.push(t);
      walletWindow.set(input.creatorWallet, recent);

      const approvalToken = newSecret();
      const creatorKey = newSecret();
      const creatorXHandle = (req.user as { twitterUsername?: string } | undefined)?.twitterUsername ?? null;
      const request = await deps.createLaunchRequest({
        creatorWallet: input.creatorWallet,
        creatorXHandle,
        creatorEmail: input.creatorEmail || null,
        creatorKeyHash: hashSecret(creatorKey),
        charitySource: input.charitySource,
        charityId: input.charityId,
        charityName,
        charityEmail,
        name: input.name,
        symbol: input.symbol,
        description: input.description || null,
        imageUrl: input.imageUrl || null,
        initialBuyAmount: input.initialBuyAmount,
        donateCreatorPercent: input.donateCreatorPercent,
        status: LAUNCH_REQUEST_STATUS.PENDING,
        approvalTokenHash: hashSecret(approvalToken),
        expiresAt: new Date(now().getTime() + LAUNCH_REQUEST_TTL_MS),
      });

      let emailSent = false;
      if (charityEmail) {
        const sent = await deps.sendPermissionEmail(request, reviewLink(approvalToken));
        emailSent = sent.success;
        if (emailSent) await deps.updateLaunchRequest(request.id, LAUNCH_REQUEST_STATUS.PENDING, { charityEmailSent: true });
      }
      await deps.createAuditLog({
        action: "LAUNCH_REQUEST_CREATED",
        entityType: "launch_request",
        entityId: request.id,
        actorWallet: input.creatorWallet,
        details: JSON.stringify({ charitySource: input.charitySource, charityId: input.charityId, charityName, symbol: input.symbol, emailSent, hasCharityEmail: !!charityEmail }),
      });

      res.json({
        success: true,
        requestId: request.id,
        creatorKey, // only ever returned here (and in the creator's emailed launch link)
        charityEmailFound: !!charityEmail,
        emailSent,
        message: !charityEmail
          ? NO_CHARITY_EMAIL_MESSAGE
          : emailSent
            ? `Request sent to ${charityName}. You'll be able to launch once the charity approves.`
            : EMAIL_NOT_SENT_MESSAGE,
      });
    } catch (error) {
      console.error("Launch request error:", error);
      res.status(500).json({ success: false, error: "Failed to create the request" });
    }
  });

  // ---- Creator: their requests (by id and creator key) ----
  app.post("/api/launch-requests/mine", deps.rateLimit, async (req, res) => {
    try {
      const items: { id?: unknown; key?: unknown }[] = Array.isArray(req.body?.items) ? req.body.items.slice(0, 50) : [];
      const requests = [];
      for (const item of items) {
        if (typeof item.id !== "string") continue;
        const request = await deps.getLaunchRequestById(item.id);
        if (request && isCreator(item.key, request)) requests.push(creatorView(request, now()));
      }
      res.json({ requests });
    } catch (error) {
      console.error("Launch request list error:", error);
      res.status(500).json({ error: "Failed to load requests" });
    }
  });

  app.get("/api/launch-requests/:id", deps.rateLimit, async (req, res) => {
    const request = await deps.getLaunchRequestById(req.params.id).catch(() => undefined);
    if (!request || !isCreator(req.query.key, request)) {
      return res.status(404).json({ error: "Request not found" });
    }
    res.json(creatorView(request, now()));
  });

  // ---- Charity: review, approve, decline (by the emailed token) ----
  async function requestForToken(token: unknown) {
    if (typeof token !== "string" || token.length < 20) return undefined;
    return deps.getLaunchRequestByTokenHash(hashSecret(token));
  }

  async function charityFor(request: LaunchRequest): Promise<Charity | undefined> {
    if (request.charityRecordId) return deps.getCharityById(request.charityRecordId);
    return request.charitySource === "local" ? deps.getCharityById(request.charityId) : deps.getCharityByChangeId(request.charityId);
  }

  app.get("/api/launch-requests/review/details", deps.rateLimit, async (req, res) => {
    const request = await requestForToken(req.query.token).catch(() => undefined);
    if (!request) return res.status(404).json({ error: "This link isn't valid." });
    res.json(reviewView(request, now(), await charityFor(request)));
  });

  // Shared checks for a decision: the request must still be pending and unexpired
  async function openRequest(token: unknown, res: import("express").Response) {
    const request = await requestForToken(token);
    if (!request) {
      res.status(404).json({ success: false, error: "This link isn't valid." });
      return undefined;
    }
    const status = effectiveStatus(request, now());
    if (status === LAUNCH_REQUEST_STATUS.EXPIRED) {
      res.status(410).json({ success: false, error: "This request has expired. The creator can send a new one." });
      return undefined;
    }
    if (status !== LAUNCH_REQUEST_STATUS.PENDING) {
      res.status(409).json({ success: false, error: `This request was already ${status}.` });
      return undefined;
    }
    return request;
  }

  app.post("/api/launch-requests/review/approve", deps.rateLimit, async (req, res) => {
    try {
      const request = await openRequest(req.body?.token, res);
      if (!request) return;
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) || null : null;

      // How the charity receives its share
      let choice: RecipientChoice;
      const existing = await charityFor(request);
      if (req.body?.recipientType === "wallet") {
        const wallet = typeof req.body.walletAddress === "string" ? req.body.walletAddress.trim() : "";
        if (!isValidSolanaPublicKey(wallet)) {
          return res.status(400).json({ success: false, error: "That isn't a valid Solana wallet address" });
        }
        choice = { type: "wallet", value: wallet };
      } else if (req.body?.recipientType === "twitter") {
        // The same rule as confirming an X handle: the signed-in X account must be the handle
        const signedInAs = (req.user as { twitterUsername?: string } | undefined)?.twitterUsername;
        if (!signedInAs) return res.status(401).json({ success: false, error: "Sign in with your charity's X account to approve with it." });
        const required = handleOnFile(existing);
        if (required && !sameXHandle(signedInAs, required)) {
          return res.status(403).json({
            success: false,
            signedInAs,
            required,
            error: `You're signed in as @${signedInAs}, but this charity's X account is @${required}. Sign in with @${required} to approve.`,
          });
        }
        const handle = normalizeXHandle(required ?? signedInAs);
        if (!handle.ok) return res.status(400).json({ success: false, error: handle.error });
        choice = { type: "twitter", value: handle.handle };
      } else {
        return res.status(400).json({ success: false, error: "Choose how your charity receives its share: a Solana wallet or your X account." });
      }

      // Onboard the charity record (the directory record, or a new one for a Change API nonprofit)
      let record = existing;
      if (record && isExcludedRecord(record)) return res.status(400).json({ success: false, error: EXCLUDED_REQUEST_MESSAGE });
      if (record && isCharityOnboarded(record)) {
        // Never change a charity that is already set up; it approves with its current payout
        if (!sameRecipient(charityRecipient(record), choice)) {
          return res.status(409).json({ success: false, error: "Your charity is already set up on GoodBags with a different payout. Approve with that payout, or contact GoodBags to change it." });
        }
      } else {
        const payout: Partial<Charity> = choice.type === "wallet"
          ? { walletAddress: choice.value, payoutMethod: "wallet" }
          : { twitterHandle: choice.value, xHandleVerified: true, payoutMethod: "twitter" };
        // The link was emailed to this address, so opening it verifies that address (never a different one)
        const sameAddress = !record?.email || record.email.toLowerCase() === request.charityEmail?.toLowerCase();
        const emailProof = request.charityEmail && sameAddress
          ? { email: record?.email ?? request.charityEmail, emailVerifiedAt: record?.emailVerifiedAt ?? now() }
          : {};
        if (record) {
          record = await deps.updateCharityFields(record.id, { ...payout, ...emailProof });
        } else {
          const nonprofit = await deps.getChangeNonprofit(request.charityId);
          if (nonprofit && isExcludedOrganization(nonprofit)) return res.status(400).json({ success: false, error: EXCLUDED_REQUEST_MESSAGE });
          record = await deps.createCharity({
            name: nonprofit?.name ?? request.charityName,
            description: nonprofit?.mission ?? null,
            category: nonprofit?.category ?? "other",
            website: nonprofit?.website ?? null,
            source: "change",
            changeId: request.charityId,
            registrationNumber: nonprofit?.ein ?? null,
            status: CHARITY_STATUS.APPROVED,
            verifiedAt: now(),
            ...payout,
            ...emailProof,
          } as InsertCharity);
        }
        if (!record) return res.status(404).json({ success: false, error: "Charity not found" });
        await deps.createAuditLog({
          action: "CHARITY_ONBOARDED_VIA_LAUNCH_REQUEST",
          entityType: "charity",
          entityId: record.id,
          details: JSON.stringify({ launchRequestId: request.id, recipientType: choice.type, recipient: choice.value }),
        });
      }

      const updated = await deps.updateLaunchRequest(request.id, LAUNCH_REQUEST_STATUS.PENDING, {
        status: LAUNCH_REQUEST_STATUS.APPROVED,
        confirmedRecipientType: choice.type,
        confirmedRecipient: choice.value,
        charityRecordId: record!.id,
        decisionNote: note,
        decidedAt: now(),
        updatedAt: now(),
      });
      if (!updated) return res.status(409).json({ success: false, error: "This request was already decided." });

      await deps.createAuditLog({
        action: "LAUNCH_REQUEST_APPROVED",
        entityType: "launch_request",
        entityId: request.id,
        details: JSON.stringify({ charityRecordId: record!.id, recipientType: choice.type, recipient: choice.value }),
      });
      if (updated.creatorEmail) await notifyCreator(updated);
      res.json({ success: true, status: LAUNCH_REQUEST_STATUS.APPROVED, charityId: record!.id });
    } catch (error) {
      console.error("Launch request approval error:", error);
      res.status(500).json({ success: false, error: "Failed to approve the request" });
    }
  });

  app.post("/api/launch-requests/review/decline", deps.rateLimit, async (req, res) => {
    try {
      const request = await openRequest(req.body?.token, res);
      if (!request) return;
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) || null : null;
      const updated = await deps.updateLaunchRequest(request.id, LAUNCH_REQUEST_STATUS.PENDING, {
        status: LAUNCH_REQUEST_STATUS.DECLINED,
        decisionNote: note,
        decidedAt: now(),
        updatedAt: now(),
      });
      if (!updated) return res.status(409).json({ success: false, error: "This request was already decided." });
      await deps.createAuditLog({
        action: "LAUNCH_REQUEST_DECLINED",
        entityType: "launch_request",
        entityId: request.id,
        details: JSON.stringify({ note }),
      });
      if (updated.creatorEmail) await notifyCreator(updated);
      res.json({ success: true, status: LAUNCH_REQUEST_STATUS.DECLINED });
    } catch (error) {
      console.error("Launch request decline error:", error);
      res.status(500).json({ success: false, error: "Failed to decline the request" });
    }
  });

  // ---- Admin: list requests, and send the approval email to a contact the admin found ----
  const adminOnly: RequestHandler = (req, res, next) => {
    if (!deps.isAdminAuthorized(req.headers["x-admin-secret"] as string | undefined)) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    next();
  };

  app.get("/api/admin/launch-requests", adminOnly, async (_req, res) => {
    try {
      const requests = await deps.listLaunchRequests();
      res.json({
        requests: requests.map((r) => ({
          id: r.id,
          status: effectiveStatus(r, now()),
          charitySource: r.charitySource,
          charityId: r.charityId,
          charityName: r.charityName,
          charityEmail: r.charityEmail,
          charityEmailSent: r.charityEmailSent,
          coinName: r.name,
          coinSymbol: r.symbol,
          creatorWallet: r.creatorWallet,
          createdAt: r.createdAt,
          expiresAt: r.expiresAt,
        })),
      });
    } catch (error) {
      console.error("Admin launch request list error:", error);
      res.status(500).json({ error: "Failed to load launch requests" });
    }
  });

  const adminEmailSchema = z.object({
    email: z.string().trim().email("Enter a valid email address").max(200),
    saveToCharity: z.boolean().optional(),
  });

  app.post("/api/admin/launch-requests/:id/send-email", adminOnly, async (req, res) => {
    try {
      const parsed = adminEmailSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: parsed.error.errors.map((e) => e.message).join(", ") });
      const { email, saveToCharity } = parsed.data;

      const request = await deps.getLaunchRequestById(req.params.id);
      if (!request) return res.status(404).json({ error: "Launch request not found" });
      const status = effectiveStatus(request, now());
      if (status !== LAUNCH_REQUEST_STATUS.PENDING) {
        return res.status(400).json({ error: `Only a pending request can be emailed; this one is ${status}.` });
      }

      // A fresh token replaces the old one, so any earlier link stops working
      const token = newSecret();
      const updated = await deps.updateLaunchRequest(request.id, LAUNCH_REQUEST_STATUS.PENDING, {
        approvalTokenHash: hashSecret(token),
        charityEmail: email,
        charityEmailSent: false,
        updatedAt: now(),
      });
      if (!updated) return res.status(409).json({ error: "This request was just decided." });

      const sent = await deps.sendPermissionEmail(updated, reviewLink(token));
      if (sent.success) await deps.updateLaunchRequest(request.id, LAUNCH_REQUEST_STATUS.PENDING, { charityEmailSent: true });

      // So future requests reach the charity: a local record gets the address if it has none
      let charityEmailSaved = false;
      let charityEmailNote: string | null = null;
      if (saveToCharity) {
        const record = request.charitySource === "local" ? await deps.getCharityById(request.charityId) : undefined;
        if (!record) {
          charityEmailNote = "Only a GoodBags directory record can store an email.";
        } else if (record.email && record.email.toLowerCase() !== email.toLowerCase()) {
          charityEmailNote = `The charity record already has ${record.email}; it was not changed.`;
        } else {
          await deps.updateCharityFields(record.id, { email });
          charityEmailSaved = true;
        }
      }

      await deps.createAuditLog({
        action: "LAUNCH_REQUEST_EMAIL_SENT_BY_ADMIN",
        entityType: "launch_request",
        entityId: request.id,
        details: JSON.stringify({ to: email, sent: sent.success, error: sent.error ?? null, charityEmailSaved, charityId: request.charityId }),
      });

      res.json({
        success: sent.success,
        emailSent: sent.success,
        charityEmailSaved,
        charityEmailNote,
        error: sent.success ? undefined : `The email couldn't be sent: ${sent.error ?? "unknown error"}`,
      });
    } catch (error) {
      console.error("Admin launch request email error:", error);
      res.status(500).json({ error: "Failed to send the approval email" });
    }
  });

  // Keys are stored only as hashes, so the emailed launch link carries its own key
  // (the key in the creator's browser keeps working)
  async function notifyCreator(request: LaunchRequest) {
    let link = `${appUrl()}/my-impact`;
    if (request.status === LAUNCH_REQUEST_STATUS.APPROVED) {
      const key = newSecret();
      const keyed = await deps.updateLaunchRequest(request.id, request.status, { creatorLinkKeyHash: hashSecret(key) });
      if (keyed) link = launchLink(keyed, key);
    }
    const sent = await deps.sendDecisionEmail(request, link);
    if (!sent.success) console.warn(`[Launch request] Creator not notified by email: ${sent.error}`);
  }
}

/**
 * In front of the launch routes: a launch that names a request (launchRequestId + creatorKey) is
 * checked and rewritten to the request's charity record, coin details and tier. On the final
 * /api/tokens/launch step the request is claimed (approved to launched) before the token is saved,
 * so it can't be used twice. res.locals.launchRequest tells that route to mark the coin approved.
 */
export function registerLaunchRequestGuard(app: Express, deps: Pick<LaunchRequestDeps, "getLaunchRequestById" | "getCharityById" | "updateLaunchRequest" | "now">): void {
  const now = () => deps.now?.() ?? new Date();
  const guard: RequestHandler = async (req, res, next) => {
    const { launchRequestId, creatorKey, creatorWallet } = req.body ?? {};
    if (launchRequestId === undefined || launchRequestId === null || launchRequestId === "") return next();
    try {
      const request = typeof launchRequestId === "string" ? await deps.getLaunchRequestById(launchRequestId) : undefined;
      if (!request || !isCreator(creatorKey, request)) {
        return res.status(404).json({ success: false, error: "Launch request not found" });
      }
      if (creatorWallet !== request.creatorWallet) {
        return res.status(403).json({ success: false, error: "This request belongs to a different wallet. Connect the wallet you used for the request." });
      }
      const status = effectiveStatus(request, now());
      if (status !== LAUNCH_REQUEST_STATUS.APPROVED) {
        const reason = status === LAUNCH_REQUEST_STATUS.LAUNCHED ? "has already been used to launch a coin" : status === LAUNCH_REQUEST_STATUS.EXPIRED ? "has expired" : `is ${status}`;
        return res.status(400).json({ success: false, error: `This launch request ${reason}.` });
      }
      const charity = request.charityRecordId ? await deps.getCharityById(request.charityRecordId) : undefined;
      const confirmed = request.confirmedRecipientType && request.confirmedRecipient
        ? ({ type: request.confirmedRecipientType, value: request.confirmedRecipient } as RecipientChoice)
        : null;
      if (!charity || charity.status !== CHARITY_STATUS.APPROVED || isExcludedRecord(charity) || !sameRecipient(charityRecipient(charity), confirmed)) {
        return res.status(409).json({ success: false, error: "The charity's payout has changed since it approved this request. Please contact GoodBags." });
      }

      // The request decides the charity, coin and tier; client values are ignored
      Object.assign(req.body, {
        charityId: charity.id,
        charitySource: "local",
        charitySolanaAddress: null,
        name: request.name,
        symbol: request.symbol,
        description: request.description ?? undefined,
        imageUrl: request.imageUrl ?? "",
        initialBuyAmount: request.initialBuyAmount,
        donateCreatorPercent: request.donateCreatorPercent,
        donateCreatorShare: undefined,
      });
      if (req.path === "/api/tokens/launch-tx") req.body.initialBuyAmountSol = request.initialBuyAmount;
      res.locals.launchRequest = request;
      next();
    } catch (error) {
      console.error("Launch request check failed:", error);
      res.status(500).json({ success: false, error: "Couldn't check the launch request" });
    }
  };
  for (const route of LAUNCH_REQUEST_ROUTES) app.post(route, guard);
}

/** Marks a request launched (only from approved), so it can't launch another coin */
export async function claimLaunchRequest(
  deps: Pick<LaunchRequestDeps, "updateLaunchRequest" | "now">,
  request: LaunchRequest,
  mintAddress: string,
): Promise<boolean> {
  const at = deps.now?.() ?? new Date();
  const claimed = await deps.updateLaunchRequest(request.id, LAUNCH_REQUEST_STATUS.APPROVED, {
    status: LAUNCH_REQUEST_STATUS.LAUNCHED,
    launchedMint: mintAddress,
    launchedAt: at,
    updatedAt: at,
  });
  return !!claimed;
}
