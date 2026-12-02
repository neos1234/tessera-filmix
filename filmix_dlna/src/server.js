import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import ssdpPackage from "node-ssdp";
const { Client: SsdpClient } = ssdpPackage;
import { ProxyAgent } from "undici";
import { FilmixAuthClient } from "./filmix-auth.js";
import { getMovieTitle, getMovieCandidates, listMovieOptions, chooseMovieVariant, getSeriesOptions, resolveSeriesEpisode, inferMimeType } from "./filmix-player.js";

const app = express();
const port = Number(process.env.PORT || 8099);
const logLevel = process.env.LOG_LEVEL || "info";
const renderers = new Map();
const filmixStreams = new Map();
const FILMIX_STREAM_TTL_MS = 30 * 60 * 1000;
let activeRendererId = null;

const proxyUrl = String(process.env.HTTP_PROXY_URL || "").trim();
let proxyAgent = null;
if (proxyUrl) {
  const parsedProxy = new URL(proxyUrl);
  if (parsedProxy.protocol !== "http:" || !parsedProxy.hostname || parsedProxy.pathname !== "/" ||
      parsedProxy.search || parsedProxy.hash) {
    throw new Error("HTTP proxy must be an HTTP URL such as http://192.168.1.139:10808");
  }
  proxyAgent = new ProxyAgent(proxyUrl);
  log("HTTP proxy enabled for Filmix and media upstream requests");
}
const upstreamFetch = (url, options = {}) => fetch(url, {
  ...options,
  ...(proxyAgent ? { dispatcher: proxyAgent } : {})
});
const filmixAuth = new FilmixAuthClient({
  baseUrl: process.env.FILMIX_BASE_URL || "https://filmix.gg",
  login: process.env.FILMIX_LOGIN,
  password: process.env.FILMIX_PASSWORD,
  fetchImpl: upstreamFetch
});

app.use(express.json({ limit: "256kb" }));
const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
app.use(express.static(publicDir));
app.get("/", (_req, res) => res.sendFile(path.join(publicDir, "index.html")));

const apiKey = String(process.env.API_KEY || "");
app.use("/api", (req, res, next) => {
  if (req.path === "/health" || /^\/filmix\/stream\/[a-f0-9]{64}$/.test(req.path)) return next();
  if (!apiKey) return res.status(503).json({ error: "Set API key in add-on options before using the control API" });
  const supplied = String(req.get("x-api-key") || req.get("authorization")?.replace(/^Bearer\s+/i, "") || "");
  const expectedBuffer = Buffer.from(apiKey);
  const suppliedBuffer = Buffer.from(supplied);
  if (expectedBuffer.length !== suppliedBuffer.length || !timingSafeEqual(expectedBuffer, suppliedBuffer)) {
    return res.status(401).json({ error: "Invalid API key" });
  }
  next();
});


function publicBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || "").trim();
  if (!configured) {
    const fallback = req.protocol + "://" + req.get("host");
    log("PUBLIC_BASE_URL is not set; DLNA playback URL uses request host " +
      new URL(fallback).host + ". Set public_base_url to the Home Assistant LAN address if the TV cannot reach it.");
    return fallback;
  }
  const parsed = new URL(configured);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("PUBLIC_BASE_URL must be an absolute HTTP(S) URL without credentials");
  }
  return parsed.origin;
}

function log(...args) {
  if (["trace", "debug", "info"].includes(logLevel)) console.log("[tessera-filmix]", ...args);
}

function pruneExpiredFilmixStreams() {
  const now = Date.now();
  for (const [token, stream] of filmixStreams) {
    if (stream.expiresAt <= now) filmixStreams.delete(token);
  }
  while (filmixStreams.size > 1000) {
    const oldestToken = filmixStreams.keys().next().value;
    if (!oldestToken) break;
    filmixStreams.delete(oldestToken);
  }
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

function xmlValue(xml, localName) {
  const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(xml || "").match(new RegExp("<(?:[\\w.-]+:)?" + escaped + "\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?" + escaped + "\\s*>", "i"));
  return match ? decodeXml(match[1].trim()) : "";
}

function xmlEscape(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function isLocalDeviceUrl(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== "http:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local")) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 || parts[0] === 127 ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 169 && parts[1] === 254);
}

async function fetchDeviceDescription(location) {
  if (!isLocalDeviceUrl(location)) throw new Error("Rejected non-local UPnP device description URL");
  const response = await fetch(location, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("Device description returned HTTP " + response.status);
  const xml = await response.text();
  if (xml.length > 1024 * 1024) throw new Error("Device description is too large");

  const deviceBlock = xml.match(/<(?:[\w.-]+:)?device\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?device\s*>/i)?.[1] || xml;
  const services = [...xml.matchAll(/<(?:[\w.-]+:)?service\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?service\s*>/gi)];
  let avTransport = null;
  for (const match of services) {
    const block = match[1];
    const serviceType = xmlValue(block, "serviceType");
    const controlURL = xmlValue(block, "controlURL");
    if (/\bAVTransport:\d+$/i.test(serviceType) && controlURL) {
      avTransport = {
        serviceType,
        controlURL: new URL(controlURL, location).toString()
      };
      break;
    }
  }
  if (!avTransport) throw new Error("Renderer does not advertise an AVTransport service");
  if (!isLocalDeviceUrl(avTransport.controlURL)) throw new Error("Rejected non-local AVTransport control URL");

  return {
    friendlyName: xmlValue(deviceBlock, "friendlyName"),
    manufacturer: xmlValue(deviceBlock, "manufacturer"),
    modelName: xmlValue(deviceBlock, "modelName"),
    avTransport
  };
}

function publicRenderer(device) {
  return {
    id: device.id,
    name: device.name,
    manufacturer: device.manufacturer || "",
    modelName: device.modelName || "",
    location: device.location,
    type: device.type,
    avTransport: Boolean(device.avTransport),
    lastSeen: device.lastSeen
  };
}

async function callAvTransport(device, action, values = {}) {
  const startedAt = Date.now();
  if (!device?.avTransport) throw new Error("DLNA renderer has no AVTransport control URL");
  log("DLNA SOAP request started: device=" + (device.name || device.id) + "; action=" + action);
  const { serviceType, controlURL } = device.avTransport;
  const args = Object.entries(values)
    .map(([key, value]) => "<" + key + ">" + xmlEscape(value) + "</" + key + ">")
    .join("");
  const body = '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    "<s:Body><u:" + action + " xmlns:u=\"" + xmlEscape(serviceType) + "\">" + args +
    "</u:" + action + "></s:Body></s:Envelope>";
  const response = await fetch(controlURL, {
    method: "POST",
    headers: {
      "Content-Type": 'text/xml; charset="utf-8"',
      SOAPAction: '"' + serviceType + "#" + action + '"'
    },
    body,
    signal: AbortSignal.timeout(12000)
  });
  const responseText = await response.text();
  log("DLNA SOAP response: device=" + (device.name || device.id) + "; action=" + action +
    "; http_status=" + response.status + "; elapsed_ms=" + (Date.now() - startedAt));
  if (!response.ok) {
    const code = xmlValue(responseText, "errorCode");
    const description = xmlValue(responseText, "errorDescription");
    throw new Error("DLNA " + action + " failed (HTTP " + response.status +
      (code ? ", UPnP " + code : "") + (description ? ": " + description : "") + ")");
  }
  return responseText;
}

function describeFilmixPageUrl(value) {
  try {
    const parsed = new URL(String(value || ""));
    return parsed.origin + parsed.pathname;
  } catch {
    return String(value || "<empty>").slice(0, 240);
  }
}

function buildDidlMetadata({ title, mimeType, mediaUrl }) {
  const safeTitle = xmlEscape(title || "Filmix video");
  const safeMime = xmlEscape(mimeType || "video/mp4");
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
    '<item id="0" parentID="-1" restricted="1"><dc:title>' + safeTitle +
    '</dc:title><upnp:class>object.item.videoItem</upnp:class>' +
    '<res protocolInfo="http-get:*:' + safeMime + ':*">' + xmlEscape(mediaUrl) + '</res></item></DIDL-Lite>';
}

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "tessera-filmix-dlna",
    version: "0.4.29",
    rendererCount: renderers.size,
    httpProxyEnabled: Boolean(proxyAgent),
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
    res.json({ ok: true, ...(await filmixAuth.authenticate(true)) });
  } catch (error) {
    log("Filmix authentication failed:", error.message);
    res.status(502).json({ ok: false, error: error.message });
  }
});


app.get("/api/filmix/search", async (req, res) => {
  const query = String(req.query.q || "").trim();
  if (query.length < 2 || query.length > 120) {
    return res.status(400).json({ error: "q must contain 2 to 120 characters" });
  }
  try {
    const results = await filmixAuth.search(query);
    res.setHeader("Cache-Control", "no-store");
    res.json({ query, results });
  } catch (error) {
    log("Filmix search failed:", error.message);
    res.status(502).json({ error: error.message });
  }
});

app.get("/api/filmix/movie", async (req, res) => {
  const pageUrl = String(req.query.url || "");
  const startedAt = Date.now();
  log("Filmix movie request URL length=" + pageUrl.length + " value=" + pageUrl);
  try {
    log("Filmix movie lookup started for", describeFilmixPageUrl(pageUrl));
    const playerData = await filmixAuth.getPlayerDataForUrl(pageUrl);
    const message = playerData?.message;
    const translations = message?.translations?.video;
    const translationNames = translations && typeof translations === "object"
      ? Object.keys(translations)
      : [];
    log("Filmix movie player-data received in " + (Date.now() - startedAt) +
      "ms; root_type=" + typeof playerData +
      "; root_keys=" + Object.keys(playerData || {}).join(",") +
      "; message_keys=" + Object.keys(message || {}).join(",") +
      "; video_translation_count=" + translationNames.length +
      "; translations=" + translationNames.join(" | "));
    const title = getMovieTitle(playerData);
    log("Filmix movie options parsing started");
    const resolvedOptions = await listMovieOptions(playerData, (url) => filmixAuth.fetchManifest(url));
    if (!Array.isArray(resolvedOptions)) {
      throw new Error("Filmix movie options parser returned a non-array result");
    }
    log("Filmix movie options parsing completed; option_count=" + resolvedOptions.length);
    pruneExpiredFilmixStreams();

    // Always log the real Filmix CDN source URLs. Do not hide them behind
    // include_streams: they are the actual media URLs selected by Filmix.
    // They are logged only; Tessera still receives the compact translation/quality list
    // so long CDN URLs cannot overflow the Tessera response channel.
    for (const item of resolvedOptions) {
      for (const stream of item.streams || []) {
        log("Filmix source stream: translation=" + item.translation +
          "; quality=" + stream.quality +
          "; source_url=" + stream.url);
      }
    }

    // Tessera receives only translation/quality here. When Play is pressed it
    // sends the Filmix page URL + selected quality/translation, and /resolve
    // returns the original CDN URL which is then sent directly to the renderer.
    const options = resolvedOptions.map((item) => ({
      translation: item.translation,
      qualities: item.qualities
    }));
    const streamCount = options.reduce((total, item) => total + item.qualities.length, 0);
    log("Filmix movie options parsed in " + (Date.now() - startedAt) +
      "ms; title=" + (title || "<empty>") +
      "; options_count=" + options.length +
      "; stream_count=" + streamCount +
      "; options=" + options.map((item) =>
        item.translation + "[" + item.qualities.join(",") + "]"
      ).join("; "));
    res.setHeader("Cache-Control", "no-store");
    res.json({ url: pageUrl, title, options });
  } catch (error) {
    log("Filmix movie lookup failed for", describeFilmixPageUrl(pageUrl),
      "(url_length=" + pageUrl.length +
      "; elapsed_ms=" + (Date.now() - startedAt) + "):", error.message);
    res.status(502).json({ error: error.message });
  }
});

app.get("/api/filmix/series", async (req, res) => {
  const pageUrl = String(req.query.url || "");
  try {
    const playerData = await filmixAuth.getPlayerDataForUrl(pageUrl);
    const options = await getSeriesOptions(playerData, upstreamFetch);
    res.setHeader("Cache-Control", "no-store");
    res.json({ url: pageUrl, title: getMovieTitle(playerData), options });
  } catch (error) {
    log("Filmix series lookup failed for", describeFilmixPageUrl(pageUrl) + ":", error.message);
    res.status(502).json({ error: error.message });
  }
});

app.post("/api/filmix/play-episode", async (req, res) => {
  const pageUrl = String(req.body?.url || "");
  const season = Number.parseInt(String(req.body?.season || ""), 10);
  const episode = Number.parseInt(String(req.body?.episode || ""), 10);
  const quality = String(req.body?.quality || "max");
  const translation = String(req.body?.translation || "");
  if (!Number.isInteger(season) || season < 1 || !Number.isInteger(episode) || episode < 1) {
    return res.status(400).json({ error: "Positive season and episode numbers are required" });
  }
  try {
    const playerData = await filmixAuth.getPlayerDataForUrl(pageUrl);
    const selected = await resolveSeriesEpisode(playerData, { season, episode, quality, translation }, upstreamFetch);
    if (!selected?.variant?.url) return res.status(404).json({ error: "Requested series episode or quality is not available" });
    log("Filmix episode original source URL selected for direct DLNA playback: " + selected.variant.url);
    log("Filmix episode direct source ready: host=" + new URL(selected.variant.url).host +
      "; quality=" + selected.variant.quality +
      "; translation=" + selected.translation +
      "; mime_type=" + inferMimeType(selected.variant.url));
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      title: getMovieTitle(playerData) + " — S" + season + "E" + episode,
      translation: selected.translation,
      season,
      episode,
      quality: selected.variant.quality,
      mimeType: inferMimeType(selected.variant.url),
      sourceUrl: selected.variant.url
    });
  } catch (error) {
    log("Filmix episode source resolution failed:", error.message);
    res.status(502).json({ error: error.message });
  }
});

async function resolveMovieHandler(req, res) {
  const startedAt = Date.now();
  const pageUrl = String(req.body?.url || "");
  const quality = String(req.body?.quality || "max");
  const translation = String(req.body?.translation || "");
  log("Filmix play API request: url_length=" + pageUrl.length + "; quality=" + quality +
    "; translation=" + (translation || "<default>"));
  try {
    log("Filmix play step 1/4: requesting player-data");
    const playerData = await filmixAuth.getPlayerDataForUrl(pageUrl);
    log("Filmix play step 2/4: player-data received; elapsed_ms=" + (Date.now() - startedAt));
    const candidates = await getMovieCandidates(playerData, (url) => filmixAuth.fetchManifest(url));
    if (!Array.isArray(candidates)) {
      throw new Error("Filmix candidate parser returned a non-array result: " +
        (candidates === null ? "null" : typeof candidates));
    }
    const invalidCandidate = candidates.find((item) =>
      !item || typeof item.translationName !== "string" || !Array.isArray(item.variants)
    );
    if (invalidCandidate) {
      throw new Error("Filmix candidate parser returned an invalid translation/variants entry");
    }
    log("Filmix play step 3/4: candidates resolved; candidate_count=" + candidates.length +
      "; translations=" + candidates.map((item) => item.translationName).join(" | "));
    const selected = chooseMovieVariant(candidates, { quality, translation });
    if (!selected?.variant?.url) {
      log("Filmix play failed: no matching variant; requested_quality=" + quality +
        "; requested_translation=" + (translation || "<default>") +
        "; elapsed_ms=" + (Date.now() - startedAt));
      return res.status(404).json({ error: "No playable source found for requested translation and quality" });
    }
    log("Filmix variant selected: translation=" + selected.candidate.translationName +
      "; quality=" + selected.variant.quality + "; mime_type=" + inferMimeType(selected.variant.url));
    log("Filmix source video URL resolved by add-on: " + selected.variant.url);
    log("Filmix original source URL selected for direct DLNA playback: " + selected.variant.url);
    log("Filmix direct source ready: host=" + new URL(selected.variant.url).host +
      "; quality=" + selected.variant.quality +
      "; translation=" + selected.candidate.translationName +
      "; mime_type=" + inferMimeType(selected.variant.url) +
      "; elapsed_ms=" + (Date.now() - startedAt));
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      title: getMovieTitle(playerData),
      translation: selected.candidate.translationName,
      quality: selected.variant.quality,
      mimeType: inferMimeType(selected.variant.url),
      sourceUrl: selected.variant.url
    });
  } catch (error) {
    log("Filmix source resolution failed after " + (Date.now() - startedAt) + "ms:", error.stack || error.message);
    res.status(502).json({ error: error.message });
  }
}

app.post("/api/filmix/resolve", resolveMovieHandler);
// Backward-compatible route for existing clients.
app.post("/api/filmix/play", resolveMovieHandler);

async function handleFilmixStream(req, res) {
  const streamStartedAt = Date.now();
  const entry = filmixStreams.get(String(req.params.token || ""));
  log("Filmix stream request: method=" + req.method + "; range=" + (req.headers.range || "<none>") +
    "; token_known=" + Boolean(entry));
  if (!entry || entry.expiresAt <= Date.now()) {
    filmixStreams.delete(String(req.params.token || ""));
    return res.status(404).json({ error: "Playback link expired; request a new one" });
  }
  try {
    const source = new URL(entry.mediaUrl);
    const baseHost = new URL(process.env.FILMIX_BASE_URL || "https://filmix.gg").hostname;
    const headers = {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
      "Referer": entry.referer
    };
    if (req.headers.range) headers.Range = req.headers.range;
    if (source.hostname === baseHost || source.hostname.endsWith("." + baseHost)) {
      if (filmixAuth.cookieHeader) headers.Cookie = filmixAuth.cookieHeader;
    }
    const controller = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    const upstream = await upstreamFetch(entry.mediaUrl, {
      method: req.method,
      headers,
      redirect: "follow",
      signal: controller.signal
    });
    log("Filmix stream upstream response: method=" + req.method + "; status=" + upstream.status +
      "; content_type=" + (upstream.headers.get("content-type") || entry.mimeType) +
      "; content_length=" + (upstream.headers.get("content-length") || "<unknown>") +
      "; content_range=" + (upstream.headers.get("content-range") || "<none>") +
      "; elapsed_ms=" + (Date.now() - streamStartedAt));
    res.status(upstream.status);
    for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "cache-control", "etag", "last-modified"]) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    if (!res.hasHeader("content-type")) res.setHeader("Content-Type", entry.mimeType);
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "HEAD" || !upstream.body) return res.end();
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (error) {
    if (!res.headersSent) res.status(502).json({ error: "Upstream media request failed" });
    else res.end();
    log("Filmix stream proxy failed after " + (Date.now() - streamStartedAt) + "ms:", error.stack || error.message);
  }
}

app.head("/api/filmix/stream/:token", handleFilmixStream);
app.get("/api/filmix/stream/:token", handleFilmixStream);

setInterval(() => {
  const now = Date.now();
  for (const [token, item] of filmixStreams) {
    if (item.expiresAt <= now) filmixStreams.delete(token);
  }
}, 60_000).unref();

app.get("/api/dlna/devices", (_req, res) => {
  res.json({ devices: [...renderers.values()].map(publicRenderer) });
});

app.post("/api/dlna/discover", async (_req, res) => {
  try {
    const devices = await discoverRenderers();
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, devices });
  } catch (error) {
    log("DLNA discovery failed:", error.message);
    res.status(502).json({ ok: false, error: error.message });
  }
});

app.post("/api/dlna/play", async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const { deviceId, mediaUrl, title, mimeType } = body;
  log("DLNA play request received: content_type=" + (req.get("content-type") || "<none>") +
    "; body_type=" + typeof req.body +
    "; body_keys=" + Object.keys(body).join(",") +
    "; device_id_present=" + Boolean(deviceId) +
    "; media_url_length=" + String(mediaUrl || "").length);
  if (!deviceId || !mediaUrl) {
    return res.status(400).json({
      error: "deviceId and mediaUrl are required",
      receivedKeys: Object.keys(body),
      contentType: req.get("content-type") || ""
    });
  }
  let parsed;
  try { parsed = new URL(mediaUrl); } catch {
    return res.status(400).json({ error: "mediaUrl must be an absolute URL" });
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    return res.status(400).json({ error: "Only credential-free HTTP(S) media URLs are supported" });
  }
  const device = renderers.get(String(deviceId));
  if (!device) return res.status(404).json({ error: "DLNA renderer not found; run discovery again" });
  try {
    log("DLNA media URL sent to renderer: device=" + (device.name || device.id) +
      "; title=" + (title || "Filmix video") +
      "; mime_type=" + (mimeType || "video/mp4") +
      "; media_url=" + parsed.toString());
    if (!device.avTransport) {
      const details = await fetchDeviceDescription(device.location);
      Object.assign(device, details, { name: details.friendlyName || device.name });
    }
    await callAvTransport(device, "SetAVTransportURI", {
      InstanceID: "0",
      CurrentURI: parsed.toString(),
      CurrentURIMetaData: buildDidlMetadata({ title, mimeType, mediaUrl: parsed.toString() })
    });
    await callAvTransport(device, "Play", { InstanceID: "0", Speed: "1" });
    activeRendererId = device.id;
    res.json({ ok: true, device: publicRenderer(device), title: title || "Filmix video", state: "PLAYING" });
  } catch (error) {
    log("DLNA play failed:", error.message);
    res.status(502).json({ ok: false, error: error.message });
  }
});

async function transportCommand(req, res, action) {
  const deviceId = String(req.body?.deviceId || activeRendererId || "");
  const device = renderers.get(deviceId);
  if (!device) return res.status(404).json({ error: "No active or selected DLNA renderer" });
  try {
    await callAvTransport(device, action, { InstanceID: "0" });
    if (action === "Stop" && activeRendererId === deviceId) activeRendererId = null;
    res.json({ ok: true, deviceId, action });
  } catch (error) {
    log("DLNA " + action + " failed:", error.message);
    res.status(502).json({ ok: false, error: error.message });
  }
}

app.post("/api/dlna/pause", (req, res) => transportCommand(req, res, "Pause"));
app.post("/api/dlna/stop", (req, res) => transportCommand(req, res, "Stop"));
app.post("/api/dlna/resume", (req, res) => transportCommand(req, res, "Play"));

app.get("/api/dlna/status", async (req, res) => {
  const deviceId = String(req.query.deviceId || activeRendererId || "");
  const device = renderers.get(deviceId);
  if (!device) return res.status(404).json({ error: "DLNA renderer not found" });
  try {
    const xml = await callAvTransport(device, "GetTransportInfo", { InstanceID: "0" });
    res.json({
      ok: true,
      deviceId,
      state: xmlValue(xml, "CurrentTransportState"),
      status: xmlValue(xml, "CurrentTransportStatus"),
      speed: xmlValue(xml, "CurrentSpeed")
    });
  } catch (error) {
    res.status(502).json({ ok: false, error: error.message });
  }
});

const ssdp = new SsdpClient({});
let discoveryInFlight = null;

function discoverRenderers(timeoutMs = 4500) {
  if (discoveryInFlight) return discoveryInFlight;

  const scan = new Promise((resolve) => {
    const startedAt = Date.now();
    const timer = setTimeout(() => {
      const devices = [...renderers.values()].map(publicRenderer);
      log("SSDP discovery finished in " + (Date.now() - startedAt) +
        "ms; renderer_count=" + devices.length +
        "; renderers=" + devices.map((device) => device.name).join(" | "));
      resolve(devices);
    }, timeoutMs);

    for (const target of [
      "urn:schemas-upnp-org:device:MediaRenderer:1",
      "urn:schemas-upnp-org:service:AVTransport:1"
    ]) {
      try {
        ssdp.search(target);
      } catch (error) {
        log("SSDP search failed for", target + ":", error.message);
      }
    }
  });

  discoveryInFlight = scan.finally(() => {
    if (discoveryInFlight === discoveryPromise) discoveryInFlight = null;
  });
  const discoveryPromise = discoveryInFlight;
  return discoveryInFlight;
}

ssdp.on("response", (headers) => {
  const location = headers.LOCATION || headers.Location;
  const usn = headers.USN || headers.Usn;
  if (!location || !usn || !isLocalDeviceUrl(location)) return;
  const id = usn.split("::")[0];
  const previous = renderers.get(id) || {};
  const device = {
    ...previous,
    id,
    name: previous.name || headers.SERVER || "DLNA renderer",
    location,
    type: headers.ST || headers.NT || "unknown",
    lastSeen: new Date().toISOString()
  };
  renderers.set(id, device);
  fetchDeviceDescription(location).then((details) => {
    Object.assign(device, details, { name: details.friendlyName || device.name });
  }).catch((error) => log("Device description unavailable for", id, error.message));
});

app.listen(port, "0.0.0.0", () => {
  log("HTTP API listening on :" + port);
  discoverRenderers();
});

process.on("SIGTERM", () => {
  try { ssdp.stop(); } catch {}
  if (proxyAgent) proxyAgent.close().catch(() => {});
  process.exit(0);
});
