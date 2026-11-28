import type { Express, RequestHandler } from "express";
import { CHARITY_STATUS } from "@shared/schema";
import { EXCLUDED_LAUNCH_MESSAGE, isExcludedOrganization, type OrganizationIdentity } from "@shared/excluded-organizations";

/**
 * Political advocacy organizations are not listed (shared/excluded-organizations.ts), so no coin can
 * be launched for one. This guard runs in front of the launch routes and rejects a request whose
 * charity is excluded: by its id, its local record (name, EIN, X handle or excluded status) or its
 * Change API record (name or EIN). Any other request goes on to the launch handler unchanged.
 * /api/tokens/launch-tx carries no charity (it follows /api/tokens/config), and Test Mode is not guarded.
 */
export const LAUNCH_ROUTES = ["/api/tokens/prepare", "/api/tokens/config", "/api/tokens/launch"];

export interface LaunchExclusionDeps {
  getLocalCharity: (id: string) => Promise<(OrganizationIdentity & { status: string }) | undefined>;
  getChangeNonprofit: (id: string) => Promise<OrganizationIdentity | null>;
}

export function registerLaunchExclusionGuard(app: Express, deps: LaunchExclusionDeps): void {
  const guard: RequestHandler = async (req, res, next) => {
    const { charityId, charitySource } = req.body ?? {};
    if (typeof charityId !== "string" || !charityId) return next();

    let excluded = isExcludedOrganization({ id: charityId });
    try {
      if (!excluded && charitySource !== "change") {
        const charity = await deps.getLocalCharity(charityId);
        excluded = !!charity && (charity.status === CHARITY_STATUS.EXCLUDED || isExcludedOrganization(charity));
      }
      // A missing source could mean either, so both are checked
      if (!excluded && charitySource !== "local") {
        const nonprofit = await deps.getChangeNonprofit(charityId);
        excluded = !!nonprofit && isExcludedOrganization(nonprofit);
      }
    } catch (error) {
      // A failed lookup is left to the launch handler, which runs its own charity checks
      console.error("Launch exclusion check failed:", error instanceof Error ? error.message : error);
    }

    if (excluded) {
      return res.status(400).json({ success: false, error: EXCLUDED_LAUNCH_MESSAGE });
    }
    next();
  };

  for (const route of LAUNCH_ROUTES) app.post(route, guard);
}
