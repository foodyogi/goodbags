// After the client build: renders each public page (client/src/entry-server.tsx) into
// dist/prerender/<page>.html, using dist/public/index.html as the template with that page's
// title, description, canonical and Open Graph tags (shared/page-meta.ts). server/static.ts serves
// these files for their routes, so crawlers that don't run JavaScript get the page's real text.
// Never fails the build: a page that fails is logged and keeps the plain SPA shell.
import fs from "node:fs";
import path from "node:path";
import { PAGE_META, prerenderFileName, type PageMeta } from "../shared/page-meta";

const SITE_URL = "https://goodbags.tech";

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&#39;");
}

/** Puts a page's head tags and rendered markup into the built index.html. */
export function injectPage(template: string, route: string, meta: PageMeta, body: string): string {
  const rootRe = /<div id="root"><\/div>/;
  if (!rootRe.test(template)) throw new Error('index.html has no empty <div id="root"></div>');
  const url = `${SITE_URL}${route}`;
  const title = escapeAttr(meta.title);
  const description = escapeAttr(meta.description);
  const setMeta = (html: string, attr: "name" | "property", key: string, value: string) =>
    html.replace(new RegExp(`<meta ${attr}="${key}" content="[^"]*"\\s*/?>`), () => `<meta ${attr}="${key}" content="${value}" />`);
  let html = template.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${title}</title>`);
  html = setMeta(html, "name", "description", description);
  html = setMeta(html, "property", "og:url", url);
  html = setMeta(html, "property", "og:title", title);
  html = setMeta(html, "property", "og:description", description);
  html = setMeta(html, "name", "twitter:title", title);
  html = setMeta(html, "name", "twitter:description", description);
  html = html.replace(/<link rel="canonical"[^>]*>\s*/g, "");
  html = html.replace(/<\/head>/, () => `  <link rel="canonical" href="${url}" />\n  </head>`);
  return html.replace(rootRe, () => `<div id="root">${body}</div>`);
}

/**
 * The render runs on Vite's dev server, so imported images and videos come out as
 * "/@fs/<absolute path>" or "/src/...", which only exist in dev. Point each at the hashed file
 * the client build wrote to dist/public/assets ("name-HASH.ext"); leave it if there is none.
 */
export function rewriteAssets(html: string, assetFiles: string[], warn: (msg: string) => void = () => {}): string {
  // Up to the file extension, so a folder name with "(" or ")" still matches, and CSS url(...) still ends at ")"
  const devAsset = /\/(?:@fs|src)\/[^"'\s?#]*?\.(?:png|jpe?g|webp|gif|svg|avif|ico|mp4|webm|woff2?)(?=["'\s?#)]|$)/gi;
  return html.replace(devAsset, (src) => {
    const ext = path.extname(src);
    const stem = path.basename(src, ext);
    const built = assetFiles.find((f) => f.startsWith(`${stem}-`) && f.endsWith(ext) && f.length === stem.length + ext.length + 9);
    if (built) return `/assets/${built}`;
    warn(`no built file for ${src}`);
    return src;
  });
}

export async function prerenderPages(root = process.cwd()): Promise<number> {
  const publicDir = path.resolve(root, "dist/public");
  const outDir = path.resolve(root, "dist/prerender");
  let ok = 0;
  let server: import("vite").ViteDevServer | undefined;
  try {
    const { createServer } = await import("vite");
    const template = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
    server = await createServer({
      configFile: path.resolve(root, "vite.config.ts"),
      logLevel: "error",
      server: { middlewareMode: true, hmr: false },
      appType: "custom",
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    const { render, PRERENDER_ROUTES } = await server.ssrLoadModule("/src/entry-server.tsx");
    const assetFiles = fs.existsSync(path.join(publicDir, "assets")) ? fs.readdirSync(path.join(publicDir, "assets")) : [];
    fs.mkdirSync(outDir, { recursive: true });
    for (const route of PRERENDER_ROUTES as string[]) {
      try {
        const meta = PAGE_META[route];
        if (!meta) throw new Error("no entry in shared/page-meta.ts");
        const body = rewriteAssets(render(route) as string, assetFiles, (m) => console.warn(`[prerender] ${route}: ${m}`));
        if (!/<h1[\s>]/.test(body)) throw new Error("rendered no <h1>");
        // Write then rename, so a failed write never leaves a partial page for the server to send
        const file = path.join(outDir, prerenderFileName(route));
        const tmp = `${file}.tmp`;
        try {
          fs.writeFileSync(tmp, injectPage(template, route, meta, body));
          fs.renameSync(tmp, file);
        } catch (e) {
          fs.rmSync(tmp, { force: true });
          throw e;
        }
        ok++;
      } catch (e) {
        console.warn(`[prerender] skipped ${route}: ${e instanceof Error ? e.message : e}`);
      }
    }
    console.log(`[prerender] wrote ${ok}/${PRERENDER_ROUTES.length} pages`);
  } catch (e) {
    console.warn(`[prerender] skipped all pages: ${e instanceof Error ? e.message : e}`);
  } finally {
    await server?.close();
  }
  return ok;
}
