import express from "express";
import { timingSafeEqual } from "node:crypto";
import { Client as SsdpClient } from "node-ssdp";
import { FilmixAuthClient } from "./filmix-auth.js";

const app = express();
const port = Number(process.env.PORT || 8099);
const logLevel = process.env.LOG_LEVEL || "info";
const renderers = new Map();
let activeRenderer = null;
const filmixAuth = new FilmixAuthClient({
  baseUrl: process.env.FILMIX_BASE_URL || "https://filmix.gg",
  login: process.env.FILMIX_LOGIN,
  password: process.env.FILMIX_PASSWORD
});

app.use(express.json({ limit: "256kb" }));

const apiKey = String(process.env.API_KEY || "");
app.use("/api", (req, res, next) => {
  if (req.path === "/health") return next();
  if (!apiKey) return res.status(503).json({ error: "Set API key in add-on options before using the control API" });
  const supplied = String(req.get("x-api-key") || req.get("authorization")?.replace(/^Bearer\s+/i, "") || "");
  const expectedBuffer = Buffer.from(apiKey);
  const suppliedBuffer = Buffer.from(supplied);
  if (expectedBuffer.length !== suppliedBuffer.length || !timingSafeEqual(expectedBuffer, suppliedBuffer)) {
    return res.status(401).json({ error: "Invalid API key" });
  }
  next();
});

function log(...args) {
  if (["trace", "debug", "info"].includes(logLevel)) {
    console.log("[tessera-filmix]", ...args);
  }
}

function publicRenderer(device) {
  return {
    id: device.id,
    name: device.name,
    location: device.location,
    type: device.type,
    lastSeen: device.lastSeen
  };
}

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "tessera-filmix-dlna",
    version: "0.1.0",
    rendererCount: renderers.size,
    filmixConfigured: Boolean(process.env.FILMIX_LOGIN && process.env.FILMIX_PASSWORD)
  });
});

app.get("/api/filmix/status", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await filmixAuth.status());
});

app.post("/api/filmix/authenticate", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const result = await filmixAuth.authenticate(true);
    res.json({ ok: true, ...result });
  } catch (error) {
    log("Filmix authentication failed:", error.message);
    res.status(502).json({ ok: false, error: error.message });
  }
});

app.get("/api/dlna/devices", (_req, res) => {
  res.json({ devices: [...renderers.values()].map(publicRenderer) });
});

app.post("/api/dlna/discover", (_req, res) => {
  discoverRenderers();
  res.status(202).json({ ok: true, message: "SSDP discovery started" });
});

app.post("/api/dlna/play", (req, res) => {
  const { deviceId, mediaUrl, title, mimeType } = req.body || {};
  if (!deviceId || !mediaUrl) {
    return res.status(400).json({ error: "deviceId and mediaUrl are required" });
  }
  let parsed;
  try {
    parsed = new URL(mediaUrl);
  } catch {
    return res.status(400).json({ error: "mediaUrl must be an absolute URL" });
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    return res.status(400).json({ error: "Only HTTP(S) media URLs are supported" });
  }

  // Playback is intentionally not reported as successful until a renderer
  // control-point implementation has been connected in the next milestone.
  return res.status(501).json({
    error: "DLNA playback control is not implemented yet",
    accepted: { deviceId, mediaUrl, title: title || "", mimeType: mimeType || "video/mp4" }
  });
});

app.post("/api/dlna/stop", (_req, res) => {
  if (!activeRenderer) {
    return res.status(409).json({ error: "No active DLNA session" });
  }
  return res.status(501).json({ error: "DLNA playback control is not implemented yet" });
});

const ssdp = new SsdpClient({});
function discoverRenderers() {
  const targets = [
    "urn:schemas-upnp-org:device:MediaRenderer:1",
    "urn:schemas-upnp-org:service:AVTransport:1"
  ];
  for (const target of targets) {
    try {
      ssdp.search(target);
    } catch (error) {
      log("SSDP search failed:", error.message);
    }
  }
}

ssdp.on("response", (headers, _statusCode, _rinfo) => {
  const location = headers.LOCATION || headers.Location;
  const usn = headers.USN || headers.Usn;
  if (!location || !usn) return;

  const id = usn.split("::")[0];
  const previous = renderers.get(id) || {};
  renderers.set(id, {
    id,
    name: previous.name || headers.SERVER || "DLNA renderer",
    location,
    type: headers.ST || headers.NT || "unknown",
    lastSeen: new Date().toISOString()
  });
});

app.listen(port, "0.0.0.0", () => {
  log(`HTTP API listening on :${port}`);
  discoverRenderers();
});

process.on("SIGTERM", () => {
  try { ssdp.stop(); } catch {}
  process.exit(0);
});
