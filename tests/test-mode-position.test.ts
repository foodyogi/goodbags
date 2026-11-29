import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const FORM = readFileSync(path.join(ROOT, "client/src/components/token-launch-form.tsx"), "utf8");
let render: (checked: boolean) => string;

// Bundle the real toggle and banner and render them in both states
before(async () => {
  const outDir = path.join(ROOT, "node_modules/.cache/test-mode-toggle-test");
  mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, "test-mode-toggle.mjs");
  await build({
    entryPoints: [path.join(ROOT, "client/src/components/test-mode-toggle.tsx")],
    bundle: true, format: "esm", platform: "node", jsx: "automatic", outfile, logLevel: "silent",
    alias: { "@": path.join(ROOT, "client/src"), "@shared": path.join(ROOT, "shared") },
    packages: "external",
  });
  const { TestModeToggle, TestModeBanner } = await import(outfile);
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  render = (checked) =>
    renderToString(
      React.createElement(React.Fragment, null,
        React.createElement(TestModeToggle, { checked, onCheckedChange: () => {} }),
        React.createElement(TestModeBanner, { active: checked }))
    ).replace(/<!-- -->/g, "");
});

test("the Test Mode toggle is the first thing in the launch form, above Token Name", () => {
  const formStart = FORM.indexOf("<form onSubmit=");
  const firstElement = FORM.slice(formStart).match(/\n\s*<(\w+)/)?.[1];
  assert.equal(firstElement, "TestModeToggle");
  const toggle = FORM.indexOf("<TestModeToggle", formStart);
  assert.ok(toggle < FORM.indexOf('name="name"', formStart), "toggle comes before Token Name");
  assert.ok(toggle < FORM.indexOf("<TestModeBanner", formStart), "banner follows the toggle");
  assert.match(FORM, /<TestModeToggle checked=\{testMode\} onCheckedChange=\{setTestMode\} \/>/);
});

test("there is exactly one Test Mode toggle", () => {
  assert.equal((FORM.match(/<TestModeToggle/g) ?? []).length, 1);
  assert.ok(!FORM.includes('data-testid="switch-test-mode"'), "no second, inline toggle");
  for (const checked of [false, true]) {
    const html = render(checked);
    assert.equal((html.match(/data-testid="switch-test-mode"/g) ?? []).length, 1);
    assert.equal((html.match(/data-testid="section-test-mode"/g) ?? []).length, 1);
    assert.match(html, /Test launch \(no wallet, no transaction, nothing on-chain\)/);
  }
});

test("the banner shows only while Test Mode is on, and stays in view", () => {
  const off = render(false);
  assert.ok(!off.includes("banner-test-mode"));
  assert.match(off, /aria-checked="false"/);
  const on = render(true);
  assert.match(on, /data-testid="banner-test-mode"[^>]*>.*Test Mode: nothing will be launched and no SOL will be spent\./);
  assert.match(on, /class="sticky top-2/);
  assert.match(on, /aria-checked="true"/);
  assert.match(FORM, /<TestModeBanner active=\{testMode\} \/>/);
});

test("Test Mode still drives the dry-run launch, unchanged", () => {
  // The same state decides the submit path and the dry-run endpoint
  assert.match(FORM, /needsPermission && !testMode \? requestMutation\.mutate\(data\) : launchMutation\.mutate\(data\)/);
  assert.match(FORM, /if \(testMode\) \{[\s\S]*?fetch\("\/api\/tokens\/test-launch"/);
  assert.match(FORM, /const \[testMode, setTestMode\] = useState\(false\);/);
});
