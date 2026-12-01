import express from "express";
import { timingSafeEqual } from "node:crypto";
import { Client as SsdpClient } from "node-ssdp";
import { FilmixAuthClient } from "./filmix-auth.js";

const app = express();
const port = Number(process.env.PORT || 8099);
const logLevel = process.env.LOG_LEVEL || "info";
const renderers = new Map();
let activeRendererId = null;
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
  const supplied = String(req.get("x-api-key") || req.get("authorization")?.replace(/^Bearer\\s+/i, "") || "");
  const expectedBuffer = Buffer.from(apiKey);
  const suppliedBuffer = Buffer.from(supplied);
  if (expectedBuffer.length !== suppliedBuffer.length || !timingSafeEqual(expectedBuffer, suppliedBuffer)) {
    return res.status(401).json({ error: "Invalid API key" });
  }
  next();
});

function log(...args) {
  if (["trace", "debug", "info"].includes(logLevel)) console.log("[tessera-filmix]", ...args);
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

  const deviceBlock = xml.match(/<(?:[\\w.-]+:)?device\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?device\\s*>/i)?.[1] || xml;
  const services = [...xml.matchAll(/<(?:[\\w.-]+:)?service\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?service\\s*>/gi)];
  let avTransport = null;
  for (const match of services) {
    const block = match[1];
    const serviceType = xmlValue(block, "serviceType");
    const controlURL = xmlValue(block, "controlURL");
    if (/\\bAVTransport:\\d+$/i.test(serviceType) && controlURL) {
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
  if (!device?.avTransport) throw new Error("DLNA renderer has no AVTransport control URL");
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
  if (!response.ok) {
    const code = xmlValue(responseText, "errorCode");
    const description = xmlValue(responseText, "errorDescription");
    throw new Error("DLNA " + action + " failed (HTTP " + response.status +
      (code ? ", UPnP " + code : "") + (description ? ": " + description : "") + ")");
  }
  return responseText;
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
    version: "0.2.0",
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
    res.json({ ok: true, ...(await filmixAuth.authenticate(true)) });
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

app.post("/api/dlna/play", async (req, res) => {
  const { deviceId, mediaUrl, title, mimeType } = req.body || {};
  if (!deviceId || !mediaUrl) return res.status(400).json({ error: "deviceId and mediaUrl are required" });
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
function discoverRenderers() {
  for (const target of [
    "urn:schemas-upnp-org:device:MediaRenderer:1",
    "urn:schemas-upnp-org:service:AVTransport:1"
  ]) {
    try { ssdp.search(target); } catch (error) { log("SSDP search failed:", error.message); }
  }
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
  process.exit(0);
});
