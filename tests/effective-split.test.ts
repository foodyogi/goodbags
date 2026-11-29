import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NEW_LAUNCH_CHARITY_RANGE,
  NEW_LAUNCH_MAX_CHARITY_PERCENT,
  NEW_LAUNCH_MIN_CHARITY_PERCENT,
  NEW_LAUNCH_SPLITS,
  effectiveSplitFromBps,
  formatPercent,
  hasDeployerShare,
} from "../shared/feeSplit";

test("new launches: the charity gets 60% to 75%, the creator's share is unchanged, no buyback", () => {
  assert.deepEqual(
    NEW_LAUNCH_SPLITS.map((s) => [s.tier, s.charityPercent, s.buybackPercent, s.creatorPercent]),
    [
      [0, 60, 0, 40],
      [25, 63.75, 0, 36.25],
      [50, 67.5, 0, 32.5],
      [75, 71.25, 0, 28.75],
      [100, 75, 0, 25],
    ]
  );
  // The creator's share at each tier is exactly what it was before (the old 3.75% buyback went to the charity)
  const before: Record<number, { charity: number; creator: number }> = {
    0: { charity: 56.25, creator: 40 }, 25: { charity: 60, creator: 36.25 }, 50: { charity: 63.75, creator: 32.5 },
    75: { charity: 67.5, creator: 28.75 }, 100: { charity: 71.25, creator: 25 },
  };
  for (const s of NEW_LAUNCH_SPLITS) {
    assert.equal(s.charityPercent + s.creatorPercent, 100);
    assert.equal(s.deployerPercent, 25);
    assert.equal(s.creatorPercent, before[s.tier].creator, `tier ${s.tier} creator`);
    assert.equal(s.charityPercent, before[s.tier].charity + 3.75, `tier ${s.tier} charity`);
  }
  assert.equal(NEW_LAUNCH_MIN_CHARITY_PERCENT, 60);
  assert.equal(NEW_LAUNCH_MAX_CHARITY_PERCENT, 75);
  assert.equal(NEW_LAUNCH_CHARITY_RANGE, "60% to 75%");
});

test("coins launched before September 2026 keep their on-chain split without a deployer share", () => {
  assert.equal(hasDeployerShare("2026-02-01T17:12:12.949Z"), false); // LEMONAID
  assert.equal(hasDeployerShare("2026-02-01T16:31:59.103Z"), false); // CHDOGE
  assert.equal(hasDeployerShare("2026-11-18T00:00:00Z"), true);
  assert.deepEqual(effectiveSplitFromBps(7500, 500, 2000, false), {
    charityPercent: 75,
    buybackPercent: 5,
    creatorPercent: 20,
    deployerPercent: 0,
  });
});

test("formatPercent drops trailing zeros", () => {
  assert.equal(formatPercent(56.25), "56.25%");
  assert.equal(formatPercent(40), "40%");
  assert.equal(formatPercent(3.75), "3.75%");
});

// Static copy can't import the helper, so check it states the same figures
test("index.html and README state the new-launch range from shared/feeSplit.ts and no per-trade percentages", () => {
  for (const file of ["client/index.html", "README.md"]) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.ok(text.includes(NEW_LAUNCH_CHARITY_RANGE), `${file} states ${NEW_LAUNCH_CHARITY_RANGE}`);
    assert.ok(!/at least 56|(?<![\d.])56\.25%|71% if|(?<![\d.])3\.75%/i.test(text), `${file} still has the old figures`);
    assert.ok(!/0\.75%|of every trade/.test(text), `${file} has an outdated per-trade figure`);
  }
});

test("the README tier table matches shared/feeSplit.ts", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  for (const s of NEW_LAUNCH_SPLITS) {
    assert.ok(
      readme.includes(`| ${s.tier}% | ${formatPercent(s.charityPercent)} | ${formatPercent(s.creatorPercent)} |`),
      `README row for ${s.tier}%`
    );
  }
});

test("coins launched between September 2026 and 1.0.21 keep their 3.75% buyback split on their pages", () => {
  // Stored on-chain split of such a coin (7500/500/2000 with the deployer share)
  assert.deepEqual(effectiveSplitFromBps(7500, 500, 2000, true), {
    charityPercent: 56.25,
    buybackPercent: 3.75,
    creatorPercent: 40,
    deployerPercent: 25,
  });
});
