import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("all version strings match package.json", () => {
  const version = JSON.parse(read("package.json")).version;
  const lock = JSON.parse(read("package-lock.json"));
  const changelogVersion = read("CHANGELOG.md").match(/^## (\d+\.\d+\.\d+)/m)?.[1];

  assert.equal(lock.version, version, "package-lock.json version");
  assert.equal(lock.packages[""].version, version, "package-lock.json packages[\"\"] version");
  assert.equal(changelogVersion, version, "latest CHANGELOG.md entry");
});

// Any other tracked file that labels the app version (a badge, build info, llms.txt, crawler HTML,
// JSON-LD softwareVersion, README, CLAUDE.md, constants) must carry the same version
test("no other surface carries a different app version", () => {
  const version = JSON.parse(read("package.json")).version;
  const files = execSync("git ls-files", { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(ts|tsx|js|html|md|txt|json)$/.test(f))
    .filter((f) => !/^(package(-lock)?\.json|CHANGELOG\.md|migrations\/|patches\/|tests\/)/.test(f))
    .filter((f) => existsSync(new URL(`../${f}`, import.meta.url))); // tracked but deleted in the working tree
  const label = /(?:APP_VERSION|softwareVersion|GoodBags v|Version:?)\s*[=:]?\s*["'`]?v?(\d+\.\d+\.\d+)/gi;
  const stale: string[] = [];
  for (const file of files) {
    for (const match of read(file).matchAll(label)) {
      if (match[1] !== version) stale.push(`${file}: ${match[0]}`);
    }
  }
  assert.deepEqual(stale, [], `version labels not bumped to ${version}`);
});

// The footer label is read from package.json at build time, so it can never fall behind a bump
test("the footer version label comes from package.json", async () => {
  const version = JSON.parse(read("package.json")).version;
  const footer = read("client/src/components/footer.tsx");
  assert.match(footer, /import \{ APP_VERSION \} from "@shared\/version";/);
  assert.match(footer, /data-testid="text-app-version">v\{APP_VERSION\}</);
  assert.ok(!/\d+\.\d+\.\d+/.test(footer), "no hard-coded version in the footer");
  assert.match(read("shared/version.ts"), /import \{ version \} from "\.\.\/package\.json";/);
  const { APP_VERSION } = await import("../shared/version");
  assert.equal(APP_VERSION, version);
});
