import type { Express, RequestHandler } from "express";
import { CHARITY_STATUS, type Charity, type InsertAuditLog } from "@shared/schema";
import { isValidSolanaPublicKey } from "@shared/solana";
import { normalizeXHandle, sameXHandle } from "@shared/x-handle";
import { isCharityOnboarded } from "@shared/charities";

/**
 * Charity onboarding routes:
 * - POST /api/charities/:id/confirm-x: a charity confirms its X handle by signing in with that
 *   X account (the existing X login). Only a matching account sets xHandleVerified.
 * - POST /api/admin/charities/:id/edit: admin corrects a charity's X handle or Solana wallet.
 * - GET /api/admin/charities/:id/duplicates and POST /api/admin/charities/:id/approve: approving an
 *   application that is the same organisation as a directory charity merges it into that record.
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
  rateLimit: RequestHandler;
}

export interface DuplicateCharity {
  id: string;
  name: string;
  website: string | null;
  twitterHandle: string | null;
  reasons: ("EIN" | "X handle" | "website domain")[];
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

/** Approved directory charities that are the same organisation: same EIN, X handle or website domain. */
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
    if (reasons.length) {
      duplicates.push({ id: c.id, name: c.name, website: c.website, twitterHandle: c.twitterHandle, reasons });
    }
  }
  return duplicates;
}

/**
 * The application's verified data, written onto the directory record that is kept. The directory
 * keeps its id, name, description, listing and logo, so existing links and coins keep working.
 */
export function mergedFields(application: Charity, target: Charity, now = new Date()): Partial<Charity> {
  const fields: Partial<Charity> = {
    status: CHARITY_STATUS.APPROVED,
    verifiedAt: now,
    payoutMethod: application.payoutMethod,
    email: application.email ?? target.email,
    emailVerifiedAt: application.emailVerifiedAt,
    registrationNumber: application.registrationNumber ?? target.registrationNumber,
    submitterWallet: application.submitterWallet ?? target.submitterWallet,
  };
  if (application.twitterHandle) {
    fields.twitterHandle = application.twitterHandle;
    // Never carry a confirmation over to a different handle
    fields.xHandleVerified = application.xHandleVerified === true ||
      (target.xHandleVerified === true && sameXHandle(application.twitterHandle, target.twitterHandle));
  }
  if (application.walletAddress) {
    fields.walletAddress = application.walletAddress;
    fields.walletVerifiedAt = application.walletVerifiedAt;
  }
  if (application.everyOrgVerified) {
    Object.assign(fields, {
      everyOrgId: application.everyOrgId,
      everyOrgSlug: application.everyOrgSlug,
      everyOrgVerified: true,
      everyOrgVerifiedAt: application.everyOrgVerifiedAt,
      everyOrgName: application.everyOrgName,
      everyOrgDescription: application.everyOrgDescription,
      everyOrgWebsite: application.everyOrgWebsite,
      everyOrgLogoUrl: application.everyOrgLogoUrl,
      everyOrgIsDisbursable: application.everyOrgIsDisbursable,
    });
  }
  return fields;
}

/**
 * What the seed may update on an existing directory record at startup. Once a charity has claimed
 * its listing (verified email through an application) or confirmed its X handle, the seed no
 * longer overwrites its handle or payout method.
 */
export function seedUpdateFor(
  existing: Pick<Charity, "emailVerifiedAt" | "xHandleVerified">,
  seed: { twitterHandle: string | null; payoutMethod: string; countryCode: string; countryName: string },
): Partial<Charity> {
  const country = { countryCode: seed.countryCode, countryName: seed.countryName };
  if (existing.emailVerifiedAt || existing.xHandleVerified) return country;
  return { twitterHandle: seed.twitterHandle, payoutMethod: seed.payoutMethod, ...country };
}

// The same checks the approve route has always made, plus a valid X handle for X payout
function approvalBlocker(charity: Charity): string | null {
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
      if (!charity || charity.status === CHARITY_STATUS.DENIED) {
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
      res.json({ duplicates: findDuplicateCharities(charity, await deps.getCharities()) });
    } catch (error) {
      console.error("Charity duplicates error:", error);
      res.status(500).json({ error: "Failed to check for duplicates" });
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
        await deps.updateCharityFields(target.id, fields);
        // Hide the application so the organisation is listed once
        await deps.updateCharityStatus(charity.id, CHARITY_STATUS.MERGED);
        await deps.createAuditLog({
          action: "CHARITY_MERGED",
          entityType: "charity",
          entityId: charity.id,
          details: JSON.stringify({
            name: charity.name,
            mergedInto: target.id,
            mergedIntoName: target.name,
            reasons: duplicates.find((d) => d.id === target.id)?.reasons,
            copied: Object.keys(fields),
          }),
        });
        await deps.createAuditLog({
          action: "CHARITY_APPROVED",
          entityType: "charity",
          entityId: target.id,
          details: JSON.stringify({ name: target.name, mergedFrom: charity.id, walletAddress: fields.walletAddress ?? target.walletAddress }),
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
}
