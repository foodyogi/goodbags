import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
let render: (props: Record<string, unknown>, view?: boolean) => string;

// Bundle the real component (path aliases resolved) and render it to HTML
before(async () => {
  const outDir = path.join(ROOT, "node_modules/.cache/coin-preview-test");
  mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, "coin-preview.mjs");
  await build({
    entryPoints: [path.join(ROOT, "client/src/components/coin-preview.tsx")],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    outfile,
    logLevel: "silent",
    alias: { "@": path.join(ROOT, "client/src"), "@shared": path.join(ROOT, "shared") },
    packages: "external",
  });
  const { CoinPreview, CoinPreviewView } = await import(outfile);
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  render = (props, view = false) =>
    renderToString(React.createElement(view ? CoinPreviewView : CoinPreview, props)).replace(/<!-- -->/g, "");
});

const UPLOADED = "https://goodbags.tech/objects/uploads/9f1c2b7e-coin.png";
const PASTED = "https://example.org/images/tails.webp";

for (const [label, url] of [["an uploaded image", UPLOADED], ["a pasted URL", PASTED]] as const) {
  test(`the preview shows ${label} as a round coin with its name and ticker`, () => {
    const html = render({ imageUrl: url, name: "Happy Tails", symbol: "tails" });
    assert.match(html, /data-testid="coin-preview"/);
    assert.ok(html.includes(`src="${url}"`));
    assert.match(html, /rounded-full/);
    assert.match(html, /h-24 w-24/); // about 96px
    assert.match(html, /object-cover/);
    assert.match(html, /data-testid="coin-preview-name">Happy Tails</);
    assert.match(html, /data-testid="coin-preview-symbol">\$TAILS</);
    assert.ok(!html.includes("didn't load"));
  });
}

test("a link that fails to load shows a placeholder and a short message, not a broken image", () => {
  const html = render({ imageUrl: PASTED, name: "Happy Tails", symbol: "TAILS", failed: true }, true);
  assert.ok(!html.includes("<img"), "no broken image");
  assert.match(html, /data-testid="coin-preview-placeholder"/);
  assert.match(html, /data-testid="coin-preview-error">This image link didn(&#x27;|')t load, check the URL</);
});

test("there is no preview without an image, and Remove appears only where it's offered", () => {
  assert.equal(render({ imageUrl: "", name: "X" }), "");
  assert.equal(render({ imageUrl: "   " }), "");
  assert.equal(render({ imageUrl: null }), "");
  assert.match(render({ imageUrl: PASTED, onRemove: () => {} }), /data-testid="button-remove-image"[^>]*>.*Remove/);
  assert.ok(!render({ imageUrl: PASTED }).includes("button-remove-image"));
  // Placeholder text until the creator has typed a name and ticker
  assert.match(render({ imageUrl: PASTED }), /Your coin.*\$TICKER/);
});

test("the launch form, the approval page and the request card share the preview", () => {
  const form = readFileSync(path.join(ROOT, "client/src/components/token-launch-form.tsx"), "utf8");
  // One preview under both image options, fed by the live imageUrl, with Remove clearing it
  const upload = form.indexOf('{imageSource === "upload" && (');
  const preview = form.indexOf("<CoinPreview", upload);
  assert.ok(upload > 0 && preview > upload, "preview comes after both image options");
  assert.match(form.slice(preview, preview + 300), /imageUrl=\{watchedImageUrl\}[\s\S]*onRemove=\{\(\) => form\.setValue\("imageUrl", ""/);
  assert.match(form, /const watchedImageUrl = form\.watch\("imageUrl"\);/);
  // Upload puts the uploaded file's URL in imageUrl, so it previews like a pasted link
  assert.match(form, /form\.setValue\("imageUrl", imageUrl\);/);

  const page = readFileSync(path.join(ROOT, "client/src/pages/charity-launch-request.tsx"), "utf8");
  assert.match(page, /<CoinPreview imageUrl=\{request\.coin\.imageUrl\}/);
  assert.ok(!page.includes("<img"), "the approval page uses the shared preview");
  const card = readFileSync(path.join(ROOT, "client/src/components/launch-requests-list.tsx"), "utf8");
  assert.match(card, /<CoinPreview imageUrl=\{request\.coin\.imageUrl\}/);
});
