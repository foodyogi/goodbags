import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { CHARITY_STATUS } from "../shared/schema";
import { EXCLUDED_LAUNCH_MESSAGE } from "../shared/excluded-organizations";
import { LAUNCH_ROUTES, registerLaunchExclusionGuard } from "../server/launch-exclusion";

const local: Record<string, { id: string; name: string; status: string; registrationNumber?: string | null; twitterHandle?: string | null }> = {
  "food-yoga-international": { id: "food-yoga-international", name: "Food Yoga International", status: CHARITY_STATUS.APPROVED, twitterHandle: "fflglobal" },
  "uuid-pp": { id: "uuid-pp", name: "Planned Parenthood Federation of America", status: CHARITY_STATUS.APPROVED },
  "uuid-hidden": { id: "uuid-hidden", name: "Renamed Org", status: CHARITY_STATUS.EXCLUDED },
  "uuid-ein": { id: "uuid-ein", name: "Some Other Name", status: CHARITY_STATUS.APPROVED, registrationNumber: "13-2875808" },
};
const change: Record<string, { id: string; name: string; ein?: string | null }> = {
  "chg-rescue": { id: "chg-rescue", name: "Happy Tails Rescue", ein: "111111111" },
  "chg-splc": { id: "chg-splc", name: "SPLC Inc (renamed)", ein: "63-0598743" },
  "chg-greenpeace": { id: "chg-greenpeace", name: "Greenpeace Fund", ein: null },
};

let server: Server;
let reached: string[];
let changeDown = false;

before(async () => {
  const app = express();
  app.use(express.json());
  registerLaunchExclusionGuard(app, {
    getLocalCharity: async (id) => local[id],
    getChangeNonprofit: async (id) => {
      if (changeDown) throw new Error("Change API unavailable");
      return change[id] ?? null;
    },
  });
  // Stand-ins for the real launch handlers: the guard either rejects or passes the request on unchanged
  for (const path of [...LAUNCH_ROUTES, "/api/tokens/launch-tx", "/api/tokens/test-launch"]) {
    app.post(path, (req, res) => {
      reached.push(`${path} ${JSON.stringify(req.body)}`);
      res.json({ success: true });
    });
  }
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, () => resolve(s)); });
});
after(() => server.close());

async function post(path: string, body: unknown) {
  reached = [];
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const blocked: [string, Record<string, unknown>][] = [
  ["a seed id on the list", { charityId: "aclu", charitySource: "local" }],
  ["a local record matched by name", { charityId: "uuid-pp", charitySource: "local" }],
  ["a local record already hidden as excluded", { charityId: "uuid-hidden", charitySource: "local" }],
  ["a local record matched by EIN", { charityId: "uuid-ein", charitySource: "local" }],
  ["a Change API nonprofit matched by EIN", { charityId: "chg-splc", charitySource: "change" }],
  ["a Change API nonprofit matched by name", { charityId: "chg-greenpeace", charitySource: "change" }],
  ["a Change API nonprofit with no source given", { charityId: "chg-greenpeace" }],
  ["a local record with no source given", { charityId: "uuid-pp" }],
];

for (const route of LAUNCH_ROUTES) {
  for (const [label, body] of blocked) {
    test(`${route} rejects ${label}`, async () => {
      const res = await post(route, { ...body, name: "Coin", symbol: "COIN" });
      assert.equal(res.status, 400);
      assert.equal(res.body.success, false);
      assert.equal(res.body.error, EXCLUDED_LAUNCH_MESSAGE);
      assert.match(res.body.error, /does not list political advocacy organizations/);
      assert.deepEqual(reached, [], "the launch handler must not run");
    });
  }

  test(`${route} passes other charities through unchanged`, async () => {
    for (const body of [
      { charityId: "food-yoga-international", charitySource: "local", donateCreatorPercent: 50 },
      { charityId: "chg-rescue", charitySource: "change", charitySolanaAddress: "3psK7Pga1yoEhiMVdEjHrpNvEZiLvHwytrntFqRwwsUr" },
      { tokenMint: "abc" }, // no charity: left to the handler's own validation
    ]) {
      const res = await post(route, body);
      assert.equal(res.status, 200, JSON.stringify(body));
      assert.deepEqual(reached, [`${route} ${JSON.stringify(body)}`]);
    }
  });
}

test("a Change API outage doesn't block launches (the handler's own checks still run)", async () => {
  changeDown = true;
  try {
    const res = await post("/api/tokens/prepare", { charityId: "chg-rescue", charitySource: "change" });
    assert.equal(res.status, 200);
    // The exclusion list itself still applies without the Change API
    assert.equal((await post("/api/tokens/prepare", { charityId: "aclu", charitySource: "change" })).status, 400);
  } finally {
    changeDown = false;
  }
});

test("Test Mode and the launch transaction step are not guarded", async () => {
  for (const path of ["/api/tokens/test-launch", "/api/tokens/launch-tx"]) {
    assert.equal((await post(path, { charityId: "aclu", charitySource: "local" })).status, 200, path);
  }
});

test("the guard is registered before the launch routes in routes.ts", () => {
  const routes = readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8");
  const guard = routes.indexOf("registerLaunchExclusionGuard(app,");
  assert.ok(guard > 0, "guard not registered");
  for (const route of LAUNCH_ROUTES) {
    const handler = routes.indexOf(`app.post("${route}"`);
    assert.ok(handler > guard, `${route} is registered before the guard`);
  }
});
