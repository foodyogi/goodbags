import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeXHandle, sameXHandle } from "../shared/x-handle";
import { charityApplicationSchema } from "../shared/schema";

const ok = (input: string) => {
  const result = normalizeXHandle(input);
  assert.ok(result.ok, `${input}: ${!result.ok && result.error}`);
  return result.handle;
};
const error = (input: unknown) => {
  const result = normalizeXHandle(input);
  assert.ok(!result.ok, `${input} should be rejected`);
  return result.error;
};

test("valid handles pass through, trimmed, keeping their case", () => {
  assert.equal(ok("julianasfarm"), "julianasfarm");
  assert.equal(ok("  fflglobal "), "fflglobal");
  assert.equal(ok("UNICEF_USA"), "UNICEF_USA");
  assert.equal(ok("a"), "a");
  assert.equal(ok("abcdefghij12345"), "abcdefghij12345"); // 15 characters
});

test("a leading @ is stripped", () => {
  assert.equal(ok("@julianasfarm"), "julianasfarm");
  assert.equal(ok(" @fflglobal"), "fflglobal");
});

test("x.com and twitter.com profile URLs are reduced to the username", () => {
  assert.equal(ok("https://x.com/julianasfarm"), "julianasfarm");
  assert.equal(ok("x.com/julianasfarm"), "julianasfarm");
  assert.equal(ok("https://www.x.com/julianasfarm/"), "julianasfarm");
  assert.equal(ok("http://twitter.com/@julianasfarm?lang=en"), "julianasfarm");
  assert.equal(ok("https://mobile.twitter.com/julianasfarm/status/123"), "julianasfarm");
});

test("websites and invalid handles are rejected with a clear message", () => {
  assert.equal(error("julianasfarm.org"), "That looks like a website, not an X handle. Enter just the handle, for example julianasfarm.");
  assert.match(error("https://julianasanimalsanctuary.org"), /looks like a website/);
  assert.match(error("abcdefghij123456"), /15 characters/);
  assert.match(error("julianas farm"), /letters, numbers and underscores/);
  assert.match(error("julianas-farm"), /letters, numbers and underscores/);
  assert.match(error("https://x.com/"), /Enter your X handle/);
  assert.match(error(""), /Enter your X handle/);
  assert.match(error("@"), /Enter your X handle/);
  assert.match(error(undefined), /Enter your X handle/);
});

test("sameXHandle compares normalized handles without case", () => {
  assert.equal(sameXHandle("@JulianasFarm", "julianasfarm"), true);
  assert.equal(sameXHandle("https://x.com/julianasfarm", "julianasfarm"), true);
  assert.equal(sameXHandle("julianasfarm", "julianasfarm2"), false);
  assert.equal(sameXHandle("julianasfarm.org", "julianasfarm.org"), false);
  assert.equal(sameXHandle(null, null), false);
});

const application = {
  name: "Juliana's Animal Sanctuary",
  description: "Rescuing and caring for farm animals",
  category: "animals",
  website: "https://julianasanimalsanctuary.org",
  email: "info@julianasanimalsanctuary.org",
  payoutMethod: "twitter" as const,
};

test("the application form and the apply route save only a normalized handle", () => {
  const parsed = charityApplicationSchema.safeParse({ ...application, twitterHandle: "https://x.com/@julianasfarm" });
  assert.ok(parsed.success);
  assert.equal(parsed.data.twitterHandle, "julianasfarm");

  const rejected = charityApplicationSchema.safeParse({ ...application, twitterHandle: "julianasfarm.org" });
  assert.ok(!rejected.success);
  const issue = rejected.error.issues.find((i) => i.path[0] === "twitterHandle");
  assert.match(issue?.message ?? "", /looks like a website/);

  const missing = charityApplicationSchema.safeParse({ ...application, twitterHandle: "" });
  assert.ok(!missing.success);
  assert.equal(missing.error.issues[0].path[0], "twitterHandle");
});

test("a wallet application does not save a stray handle", () => {
  const parsed = charityApplicationSchema.safeParse({
    ...application,
    payoutMethod: "wallet",
    walletAddress: "3psK7Pga1yoEhiMVdEjHrpNvEZiLvHwytrntFqRwwsUr",
    twitterHandle: "julianasfarm.org",
  });
  assert.ok(parsed.success);
  assert.equal(parsed.data.twitterHandle, undefined);

  const noWallet = charityApplicationSchema.safeParse({ ...application, payoutMethod: "wallet" });
  assert.ok(!noWallet.success);
  assert.equal(noWallet.error.issues[0].path[0], "walletAddress");
});
