import { effectiveSplitForNewLaunch, formatPercent, type DonationTier } from "./feeSplit";

/**
 * The fee split wording the launch form shows. The charity permission email quotes the same lines,
 * so a charity approves exactly what the creator saw. Numbers come from effectiveSplitForNewLaunch.
 */
export const SPLIT_COPY = {
  intro: "Share of this coin's shared trading fees:",
  charity: "Charity",
  creator: "You (creator, including the 25% deployer share)",
  buyback: "FYI buyback (reserved, none executed yet)",
  deployerNote:
    "Bags.fm pays 25% of a coin's shared fees to the wallet that deploys it, which is you, and the GoodBags split covers the other 75%.",
} as const;

export function splitLines(tier: DonationTier): { label: string; percent: string }[] {
  const split = effectiveSplitForNewLaunch(tier);
  return [
    { label: SPLIT_COPY.charity, percent: formatPercent(split.charityPercent) },
    { label: SPLIT_COPY.creator, percent: formatPercent(split.creatorPercent) },
    { label: SPLIT_COPY.buyback, percent: formatPercent(split.buybackPercent) },
  ];
}
