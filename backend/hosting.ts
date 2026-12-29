import express, { Express } from "express";
import path from "node:path";
import fs from "node:fs";
import helmet from "helmet";

// Only this site's own code, plus the two hosts index.html names: jsDelivr for
// Bootstrap and Google for fonts. Inline styles stay allowed because the UI
// library and React's style attributes need them; inline scripts do not run.
const PAGE_POLICY = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", "https://cdn.jsdelivr.net"],
  styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net", "https://fonts.googleapis.com"],
  fontSrc: ["'self'", "https://fonts.gstatic.com"],
  imgSrc: ["'self'", "data:"],
  connectSrc: ["'self'"],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
  frameAncestors: ["'self'"],
};

/** Optional single-service hosting; API-only development remains unchanged. */
export function createHostedApp(api: Express, root: string): Express {
  const landing = path.resolve(root, "landing"), dashboard = path.resolve(root, "dashboard");
  for (const directory of [landing, dashboard]) {
    if (!fs.existsSync(path.join(directory, "index.html"))) throw new Error("Static site build is missing index.html");
  }
  const hosted = express();
  // /app redirects once; /app/ must serve its index instead of matching again.
  hosted.enable("strict routing");
  hosted.set("trust proxy", 1);
  hosted.use(helmet({ contentSecurityPolicy: { useDefaults: false, directives: PAGE_POLICY }, crossOriginResourcePolicy: { policy: "cross-origin" } }));
  hosted.use("/backend", api);
  // Unknown API requests must never receive a successful SPA HTML response.
  hosted.use("/backend", (_req, res) => { res.status(404).json({ message: "API route not found" }); });
  hosted.get("/app", (_req, res) => { res.redirect(308, "/app/"); });
  // A path with a file extension is a file, not a page. Answering a missing one
  // with the page and a 200 breaks tabs opened before a deploy: they ask for the
  // previous build's code and get HTML.
  const missingFile: express.RequestHandler = (req, res, next) => {
    if (path.extname(req.path)) { res.status(404).type("text").send("Not found"); return; }
    next();
  };
  hosted.use("/app", express.static(dashboard), missingFile);
  hosted.get("/app/{*rest}", (_req, res) => { res.sendFile(path.join(dashboard, "index.html")); });
  hosted.use(express.static(landing), missingFile);
  hosted.get("/{*rest}", (_req, res) => { res.sendFile(path.join(landing, "index.html")); });
  return hosted;
}
