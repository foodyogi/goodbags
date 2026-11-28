import type { Express, RequestHandler } from "express";
import { CHARITY_STATUS, VETTED_CHARITIES, type Charity, type InsertAuditLog } from "@shared/schema";
import { isValidSolanaPublicKey } from "@shared/solana";
import { normalizeXHandle, sameXHandle } from "@shared/x-handle";
import { isCharityOnboarded } from "@shared/charities";
import { toPublicCharity } from "@shared/public";
import { EXCLUDED_ORGANIZATION_MESSAGE, isExcludedOrganization } from "@shared/excluded-organizations";

/**
 * Charity onboarding routes:
 * - POST /api/charities/:id/confirm-x: a charity confirms its X handle by signing in with that
 *   X account (the existing X login). Only a matching account sets xHandleVerified.
 * - POST /api/admin/charities/:id/edit: admin corrects a charity's X handle or Solana wallet.
 * - GET /api/admin/charities/:id/duplicates and POST /api/admin/charities/:id/approve: approving an
 *   application that is the same organisation as a directory charity merges it into that record.
 * - POST /api/admin/charities/:id/merge: merges an already-approved duplicate into another record.
 * - GET /api/charities/:id: a merged record's id resolves to the record it was merged into.
 * Every merge runs as one transaction (deps.mergeCharity runs applyMerge in a database transaction).
 */
export interface CharityOnboardingDeps {
  isAdminAuthorized: (secret: string | undefined) => boolean;
  getCharityById: (id: string) => Promise<Charity | undefined>;
  getCharities: () => Promise<Charity[]>;
  updateCharityXHandle: (id: string, twitterHandle: string, verified: boolean) => Promise<Charity | undefined>;
  updateCharityFields: (id: string, fields: Partial<Charity>) => Promise<Charity | undefined>;
  updateCharityStatus: (id: string, status: string, verifiedAt?: Date) => Promise<Charity | undefined>;
  createAuditLog: (log: InsertAuditLog) => Promise<unknown>;
  getMergedIntoId: (id: string) => Promise<string | undefined>;
  getTokensForCharity: (id: string) => Promise<MergedToken[]>;
  mergeCharity: (plan: MergePlan) => Promise<{ movedTokens: MergedToken[] }>;
  rateLimit: RequestHandler;
}

export interface MergedToken {
  id: string;
  mintAddress: string;
}

export interface MergePlan {
  source: Charity;
  target: Charity;
  fields: Partial<Charity>;
  reasons: DuplicateCharity["reasons"];
  // Approval of a pending application also records the approval, in the same transaction
  approval: boolean;
}

/** The writes of one merge. Storage implements these on a single database transaction. */
export interface MergeOps {
  updateCharity: (id: string, fields: Partial<Charity>) => Promise<unknown>;
  tokensForCharity: (charityId: string) => Promise<MergedToken[]>;
  // Changes only launched_tokens.charity_id: never a mint, fee split, recipient or claim record
  repointTokens: (fromCharityId: string, toCharityId: string) => Promise<unknown>;
  setStatus: (id: string, status: string) => Promise<unknown>;
  audit: (log: InsertAuditLog) => Promise<unknown>;
}

export async function applyMerge(ops: MergeOps, plan: MergePlan): Promise<{ movedTokens: MergedToken[] }> {
  const { source, target, fields } = plan;
  if (Object.keys(fields).length) await ops.updateCharity(target.id, fields);
  const movedTokens = await ops.tokensForCharity(source.id);
  if (movedTokens.length) await ops.repointTokens(source.id, target.id);
  // Hide the merged record so the organisation is listed once
  await ops.setStatus(source.id, CHARITY_STATUS.MERGED);
  await ops.audit({
    action: "CHARITY_MERGED",
    entityType: "charity",
    entityId: source.id,
    details: JSON.stringify({
      name: source.name,
      mergedInto: target.id,
      mergedIntoName: target.name,
      reasons: plan.reasons,
      copied: Object.keys(fields),
      tokensMoved: movedTokens.length,
      tokens: movedTokens,
    }),
  });
  if (plan.approval) {
    await ops.audit({
      action: "CHARITY_APPROVED",
      entityType: "charity",
      entityId: target.id,
      details: JSON.stringify({ name: target.name, mergedFrom: source.id, walletAddress: fields.walletAddress ?? target.walletAddress }),
    });
  }
  return { movedTokens };
}

export interface DuplicateCharity {
  id: string;
  name: string;
  website: string | null;
  twitterHandle: string | null;
  reasons: ("EIN" | "X handle" | "website domain" | "name")[];
  // A record from the seeded directory (the preferred merge target)
  directory: boolean;
  // What the target keeps unchanged, and what a merge would copy onto it
  keeps: { twitterHandle: string | null; xHandleVerified: boolean; walletAddress: string | null; payoutMethod: string; onboarded: boolean };
  willCopy: string[];
}

const DIRECTORY_IDS = new Set<string>(VETTED_CHARITIES.map((c) => c.id));
const nameKey = (name: string | null | undefined) => (name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

const COPY_LABELS: [keyof Charity, string][] = [
  ["email", "Official email"],
  ["emailVerifiedAt", "Email verification"],
  ["registrationNumber", "EIN"],
  ["everyOrgVerified", "Every.org verification"],
  ["twitterHandle", "X handle"],
  ["xHandleVerified", "X confirmation"],
  ["walletAddress", "Solana wallet"],
  ["walletVerifiedAt", "Wallet verification"],
  ["payoutMethod", "Payout method"],
  ["submitterWallet", "Submitter wallet"],
];

export function describeCopy(fields: Partial<Charity>): string[] {
  return COPY_LABELS.filter(([key]) => key in fields).map(([, label]) => label);
}

function websiteDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase();
    return host.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

const einDigits = (ein: string | null | undefined) => (ein ? ein.replace(/\D/g, "") : "");

/** Approved charities that are the same organisation: same EIN, X handle, website domain or name. */
export function findDuplicateCharities(application: Charity, charities: Charity[]): DuplicateCharity[] {
  const ein = einDigits(application.registrationNumber);
  const domains = new Set([websiteDomain(application.website), websiteDomain(application.everyOrgWebsite)].filter(Boolean));
  const duplicates: DuplicateCharity[] = [];
  for (const c of charities) {
    if (c.id === application.id || c.status !== CHARITY_STATUS.APPROVED) continue;
    const reasons: DuplicateCharity["reasons"] = [];
    if (ein && einDigits(c.registrationNumber) === ein) reasons.push("EIN");
    if (sameXHandle(application.twitterHandle, c.twitterHandle)) reasons.push("X handle");
    const domain = websiteDomain(c.website);
    if (domain && domains.has(domain)) reasons.push("website domain");
    if (nameKey(c.name) && nameKey(c.name) === nameKey(application.name)) reasons.push("name");
    if (reasons.length) {
      duplicates.push({
        id: c.id,
        name: c.name,
        website: c.website,
        twitterHandle: c.twitterHandle,
        reasons,
        directory: DIRECTORY_IDS.has(c.id),
        keeps: {
          twitterHandle: c.twitterHandle,
          xHandleVerified: c.xHandleVerified === true,
          walletAddress: c.walletAddress,
          payoutMethod: c.payoutMethod,
          onboarded: isCharityOnboarded(c),
        },
        willCopy: describeCopy(mergedFields(application, c)),
      });
    }
  }
  // Directory records first: they are the default merge target
  return duplicates.sort((a, b) => Number(b.directory) - Number(a.directory));
}

/**
 * What a merge copies from the merged-away record onto the record that is kept. The target keeps
 * its id, name, listing and logo, and is never downgraded: a confirmed X handle, a wallet, the payout
 * method and onboarded state are never overwritten. Only what the target lacks, or what improves it,
 * is copied (official email and its verification, EIN, Every.org verification, an X confirmation).
 */
export function mergedFields(source: Charity, target: Charity): Partial<Charity> {
  const fields: Partial<Charity> = {};
  const sameEmail = !!source.email && source.email.toLowerCase() === target.email?.toLowerCase();
  if (!target.email && source.email) fields.email = source.email;
  // A verification only counts for the address that was verified
  if (!target.emailVerifiedAt && source.emailVerifiedAt && (fields.email || sameEmail)) {
    fields.emailVerifiedAt = source.emailVerifiedAt;
  }
  if (!target.registrationNumber && source.registrationNumber) fields.registrationNumber = source.registrationNumber;
  if (!target.submitterWallet && source.submitterWallet) fields.submitterWallet = source.submitterWallet;
  if (source.everyOrgVerified && !target.everyOrgVerified) {
    Object.assign(fields, {
      everyOrgId: source.everyOrgId,
      everyOrgSlug: source.everyOrgSlug,
      everyOrgVerified: true,
      everyOrgVerifiedAt: source.everyOrgVerifiedAt,
      everyOrgName: source.everyOrgName,
      everyOrgDescription: source.everyOrgDescription,
      everyOrgWebsite: source.everyOrgWebsite,
      everyOrgLogoUrl: source.everyOrgLogoUrl,
      everyOrgIsDisbursable: source.everyOrgIsDisbursable,
    });
  }

  // X handle: a confirmed handle on the target is never replaced
  const sourceHandle = normalizeXHandle(source.twitterHandle);
  if (sourceHandle.ok && target.xHandleVerified !== true) {
    if (source.xHandleVerified === true) {
      fields.twitterHandle = sourceHandle.handle;
      fields.xHandleVerified = true;
    } else if (!target.twitterHandle) {
      fields.twitterHandle = sourceHandle.handle;
      fields.xHandleVerified = false;
    }
  }
  // Wallet: only when the target has none
  if (!target.walletAddress && isValidSolanaPublicKey(source.walletAddress)) {
    fields.walletAddress = source.walletAddress;
    fields.walletVerifiedAt = source.walletVerifiedAt;
  }
  // Payout method: only for a target that isn't onboarded yet, and only to a method the merged data supports
  if (!isCharityOnboarded(target) && source.payoutMethod !== target.payoutMethod) {
    const after = { ...target, ...fields };
    const supported = source.payoutMethod === "twitter"
      ? !!after.twitterHandle && after.xHandleVerified === true
      : !!after.walletAddress;
    if (supported) fields.payoutMethod = source.payoutMethod;
  }
  return fields;
}

/**
 * What the seed may update on an existing directory record at startup. Once a charity has claimed
 * its listing (verified email through an application) or confirmed its X handle, the seed no
 * longer overwrites its handle or payout method. A merged record is never touched.
 */
export function seedUpdateFor(
  existing: Pick<Charity, "emailVerifiedAt" | "xHandleVerified" | "status">,
  seed: { twitterHandle: string | null; payoutMethod: string; countryCode: string; countryName: string },
): Partial<Charity> {
  // A merged or excluded record is left exactly as it is, so a restart never revives it
  if (existing.status === CHARITY_STATUS.MERGED || existing.status === CHARITY_STATUS.EXCLUDED) return {};
  const country = { countryCode: seed.countryCode, countryName: seed.countryName };
  if (existing.emailVerifiedAt || existing.xHandleVerified) return country;
  return { twitterHandle: seed.twitterHandle, payoutMethod: seed.payoutMethod, ...country };
}

// The same checks the approve route has always made, plus a valid X handle for X payout
/**
 * Records that match the political advocacy exclusion list (shared/excluded-organizations.ts) and
 * are not hidden yet. Startup sets these to CHARITY_STATUS.EXCLUDED; nothing is deleted and no
 * token is changed.
 */
export function charitiesToExclude(charities: Charity[]): Charity[] {
  return charities.filter((c) => c.status !== CHARITY_STATUS.EXCLUDED && isExcludedOrganization(c));
}

function approvalBlocker(charity: Charity): string | null {
  if (charity.status === CHARITY_STATUS.EXCLUDED || isExcludedOrganization(charity)) return EXCLUDED_ORGANIZATION_MESSAGE;
  if (!charity.emailVerifiedAt) return "Charity must complete email verification before approval";
  const payoutMethod = charity.payoutMethod || "wallet";
  if (payoutMethod === "wallet" && !charity.walletVerifiedAt) return "Charity must complete wallet verification before approval";
  if (payoutMethod === "twitter") {
    if (!charity.twitterHandle) return "Charity must have an X account handle configured for X payout method";
    const handle = normalizeXHandle(charity.twitterHandle);
    if (!handle.ok) return `The X handle "${charity.twitterHandle}" isn't valid (${handle.error}) Use Edit to correct it before approving.`;
  }
  return null;
}

export function registerCharityOnboardingRoutes(app: Express, deps: CharityOnboardingDeps): void {
  const adminOnly: RequestHandler = (req, res, next) => {
    if (!deps.isAdminAuthorized(req.headers["x-admin-secret"] as string | undefined)) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    next();
  };

  // A charity confirms its X handle by signing in with that X account
  app.post("/api/charities/:id/confirm-x", deps.rateLimit, async (req, res) => {
    try {
      const signedInAs = (req.user as { twitterUsername?: string } | undefined)?.twitterUsername;
      if (!signedInAs) {
        return res.status(401).json({ success: false, error: "Sign in with X to confirm your charity's X account." });
      }
      const charity = await deps.getCharityById(req.params.id);
      if (!charity || charity.status === CHARITY_STATUS.DENIED || charity.status === CHARITY_STATUS.EXCLUDED) {
        return res.status(404).json({ success: false, error: "Charity not found" });
      }
      if (charity.status === CHARITY_STATUS.MERGED) {
        const mergedInto = await deps.getMergedIntoId(charity.id);
        return res.status(409).json({ success: false, error: "This application was merged into the charity's directory listing.", mergedInto });
      }
      if (charity.payoutMethod !== "twitter") {
        return res.status(400).json({ success: false, error: "This charity is paid to its Solana wallet, so its X account doesn't need confirming." });
      }
      const required = normalizeXHandle(charity.twitterHandle);
      if (!required.ok) {
        return res.status(400).json({
          success: false,
          error: `The X handle on this application ("${charity.twitterHandle ?? ""}") isn't a valid X handle. Contact GoodBags to correct it, then confirm again.`,
        });
      }
      if (!sameXHandle(signedInAs, required.handle)) {
        return res.status(403).json({
          success: false,
          signedInAs,
          required: required.handle,
          error: `You're signed in as @${signedInAs}, but this charity's X account is @${required.handle}. Sign in with @${required.handle} to confirm it.`,
        });
      }

      const updated = charity.xHandleVerified === true
        ? charity
        : await deps.updateCharityXHandle(charity.id, required.handle, true);
      if (charity.xHandleVerified !== true) {
        await deps.createAuditLog({
          action: "CHARITY_X_CONFIRMED",
          entityType: "charity",
          entityId: charity.id,
          details: JSON.stringify({ name: charity.name, twitterHandle: required.handle, signedInAs }),
        });
      }
      res.json({
        success: true,
        twitterHandle: required.handle,
        xHandleVerified: true,
        approved: charity.status === CHARITY_STATUS.APPROVED,
        onboarded: !!updated && updated.status === CHARITY_STATUS.APPROVED && isCharityOnboarded(updated),
      });
    } catch (error) {
      console.error("Confirm X handle error:", error);
      res.status(500).json({ success: false, error: "Failed to confirm X account" });
    }
  });

  // Admin corrects a charity's X handle and/or Solana wallet
  app.post("/api/admin/charities/:id/edit", adminOnly, async (req, res) => {
    try {
      const charity = await deps.getCharityById(req.params.id);
      if (!charity) {
        return res.status(404).json({ error: "Charity not found" });
      }
      const { twitterHandle, walletAddress } = req.body ?? {};
      if (twitterHandle === undefined && walletAddress === undefined) {
        return res.status(400).json({ error: "Provide an X handle or a Solana wallet to change" });
      }

      const fields: Partial<Charity> = {};
      const changes: Record<string, { from: string | null; to: string }> = {};
      if (twitterHandle !== undefined) {
        const handle = normalizeXHandle(twitterHandle);
        if (!handle.ok) return res.status(400).json({ error: handle.error });
        if (handle.handle !== charity.twitterHandle) {
          fields.twitterHandle = handle.handle;
          // A new handle has to be confirmed again by its X account
          fields.xHandleVerified = false;
          changes.twitterHandle = { from: charity.twitterHandle, to: handle.handle };
        }
      }
      if (walletAddress !== undefined) {
        const wallet = typeof walletAddress === "string" ? walletAddress.trim() : "";
        if (!isValidSolanaPublicKey(wallet)) {
          return res.status(400).json({ error: "That isn't a valid Solana wallet address" });
        }
        if (wallet !== charity.walletAddress) {
          fields.walletAddress = wallet;
          changes.walletAddress = { from: charity.walletAddress, to: wallet };
        }
      }

      const updated = Object.keys(fields).length ? await deps.updateCharityFields(charity.id, fields) : charity;
      if (Object.keys(changes).length) {
        await deps.createAuditLog({
          action: "CHARITY_EDITED_BY_ADMIN",
          entityType: "charity",
          entityId: charity.id,
          details: JSON.stringify({ name: charity.name, changes, xHandleVerified: updated?.xHandleVerified ?? false }),
        });
      }
      res.json({
        success: true,
        charityId: charity.id,
        twitterHandle: updated?.twitterHandle ?? null,
        walletAddress: updated?.walletAddress ?? null,
        xHandleVerified: updated?.xHandleVerified === true,
      });
    } catch (error) {
      console.error("Charity edit error:", error);
      res.status(500).json({ error: "Failed to update charity" });
    }
  });

  // Admin preview: which directory charity an approval would merge into
  app.get("/api/admin/charities/:id/duplicates", adminOnly, async (req, res) => {
    try {
      const charity = await deps.getCharityById(req.params.id);
      if (!charity) {
        return res.status(404).json({ error: "Charity not found" });
      }
      const tokens = await deps.getTokensForCharity(charity.id);
      res.json({
        duplicates: findDuplicateCharities(charity, await deps.getCharities()),
        tokensToMove: tokens.length,
        tokens,
      });
    } catch (error) {
      console.error("Charity duplicates error:", error);
      res.status(500).json({ error: "Failed to check for duplicates" });
    }
  });

  // Merge an already-approved duplicate into another approved record (admin only)
  app.post("/api/admin/charities/:id/merge", adminOnly, async (req, res) => {
    try {
      const source = await deps.getCharityById(req.params.id);
      if (!source) {
        return res.status(404).json({ error: "Charity not found" });
      }
      if (source.status !== CHARITY_STATUS.APPROVED) {
        return res.status(400).json({ error: "Only approved charities are merged here. A pending application is merged when you approve it." });
      }
      const { mergeIntoId } = req.body ?? {};
      if (!mergeIntoId) {
        return res.status(400).json({ error: "Choose the record to merge into (mergeIntoId)" });
      }
      const duplicates = findDuplicateCharities(source, await deps.getCharities());
      const match = duplicates.find((d) => d.id === mergeIntoId);
      const target = match && await deps.getCharityById(mergeIntoId);
      if (!match || !target) {
        return res.status(400).json({ error: "mergeIntoId is not one of this charity's duplicates", duplicates });
      }

      const fields = mergedFields(source, target);
      const { movedTokens } = await deps.mergeCharity({ source, target, fields, reasons: match.reasons, approval: false });
      res.json({
        success: true,
        message: `Merged ${source.name} into ${target.name}`,
        charityId: target.id,
        mergedInto: target.id,
        copied: describeCopy(fields),
        tokensMoved: movedTokens.length,
      });
    } catch (error) {
      console.error("Charity merge error:", error);
      res.status(500).json({ error: "Failed to merge charity. Nothing was changed." });
    }
  });

  // Approve a charity (admin only). If it duplicates a directory charity, the admin must choose to
  // merge into it (mergeIntoId) or confirm it's a different organisation (keepSeparate).
  app.post("/api/admin/charities/:id/approve", adminOnly, async (req, res) => {
    try {
      const charity = await deps.getCharityById(req.params.id);
      if (!charity) {
        return res.status(404).json({ error: "Charity not found" });
      }
      const blocker = approvalBlocker(charity);
      if (blocker) {
        return res.status(400).json({
          error: blocker,
          emailVerified: !!charity.emailVerifiedAt,
          walletVerified: !!charity.walletVerifiedAt,
        });
      }

      const { mergeIntoId, keepSeparate } = req.body ?? {};
      const duplicates = findDuplicateCharities(charity, await deps.getCharities());

      if (duplicates.length && !keepSeparate) {
        if (!mergeIntoId) {
          return res.status(409).json({
            error: "This charity is already in the directory. Choose the record to merge it into.",
            duplicates,
          });
        }
        const target = duplicates.find((d) => d.id === mergeIntoId) && await deps.getCharityById(mergeIntoId);
        if (!target) {
          return res.status(400).json({ error: "mergeIntoId is not one of this charity's duplicates", duplicates });
        }

        const fields = mergedFields(charity, target);
        await deps.mergeCharity({
          source: charity,
          target,
          fields,
          reasons: duplicates.find((d) => d.id === target.id)?.reasons ?? [],
          approval: true,
        });
        return res.json({
          success: true,
          message: `Merged into ${target.name} and approved`,
          charityId: target.id,
          mergedInto: target.id,
        });
      }

      if (mergeIntoId && !keepSeparate) {
        return res.status(400).json({ error: "No directory charity matches this application, so there is nothing to merge into" });
      }

      await deps.updateCharityStatus(charity.id, CHARITY_STATUS.APPROVED, new Date());
      await deps.createAuditLog({
        action: "CHARITY_APPROVED",
        entityType: "charity",
        entityId: charity.id,
        details: JSON.stringify({
          name: charity.name,
          walletAddress: charity.walletAddress,
          ...(duplicates.length ? { keptSeparateFrom: duplicates.map((d) => d.id) } : {}),
        }),
      });
      res.json({
        success: true,
        message: "Charity approved successfully",
        charityId: charity.id,
      });
    } catch (error) {
      console.error("Charity approval error:", error);
      res.status(500).json({ error: "Failed to approve charity" });
    }
  });

  // Public charity by id. Only approved charities are public; a merged record's id (old links)
  // resolves to the record it was merged into
  app.get("/api/charities/:id", async (req, res) => {
    try {
      let charity = await deps.getCharityById(req.params.id);
      if (charity?.status === CHARITY_STATUS.MERGED) {
        const mergedInto = await deps.getMergedIntoId(charity.id);
        charity = mergedInto ? await deps.getCharityById(mergedInto) : undefined;
      }
      if (!charity || charity.status !== CHARITY_STATUS.APPROVED || isExcludedOrganization(charity)) {
        return res.status(404).json({ error: "Charity not found" });
      }
      res.json(toPublicCharity(charity));
    } catch (error) {
      console.error("Get charity error:", error);
      res.status(500).json({ error: "Failed to fetch charity" });
    }
  });
}
