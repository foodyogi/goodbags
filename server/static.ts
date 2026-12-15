import express, { type Express } from "express";
import fs from "fs";
import path from "path";
import { PAGE_META, normalizePath, prerenderFileName } from "@shared/page-meta";

export const ADMIN_PATH = /^\/admin(\/|\?|$)/;
const NOINDEX_META = '<meta name="robots" content="noindex, nofollow" />';

// distPath can be overridden in tests; production serves dist/public next to the server bundle
export function serveStatic(app: Express, distPath = path.resolve(__dirname, "public")) {
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  // Serve static assets with appropriate cache headers
  // Assets in /assets/ folder have content hashes, so can be cached for a long time
  // Other files should not be cached aggressively
  app.use('/assets', express.static(path.join(distPath, 'assets'), {
    maxAge: '1y', // Cache hashed assets for 1 year
    immutable: true,
  }));

  // Serve other static files with short cache time. index: false so "/" reaches the
  // catch-all below and gets the prerendered homepage.
  app.use(express.static(distPath, {
    maxAge: '1m', // Cache for only 1 minute
    etag: true,
    index: false,
  }));

  // Public pages rendered at build time (script/prerender.ts), next to dist/public
  const prerenderDir = path.resolve(distPath, "..", "prerender");

  // fall through to index.html if the file doesn't exist
  // Always serve fresh HTML with no-cache to ensure latest app version
  app.use("*", (req, res) => {
    res.set({
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0'
    });
    // Admin pages carry noindex in the HTML itself, so crawlers see it without running JS
    if (ADMIN_PATH.test(req.originalUrl)) {
      const html = fs.readFileSync(path.resolve(distPath, "index.html"), "utf8");
      return res.type("html").send(html.replace("</head>", `${NOINDEX_META}</head>`));
    }
    // A public page gets its prerendered HTML (real text, its own title); everything else the SPA shell
    const route = normalizePath(req.originalUrl);
    if ((req.method === "GET" || req.method === "HEAD") && Object.hasOwn(PAGE_META, route)) {
      const prerendered = path.join(prerenderDir, prerenderFileName(route));
      if (fs.existsSync(prerendered)) return res.sendFile(prerendered);
    }
    res.sendFile(path.resolve(distPath, "index.html"));
  });
}
