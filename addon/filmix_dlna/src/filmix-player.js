const decodeKeys = [
  "2owKDUoGzsuLNEyhNx",
  "19n1iKBr89ubskS5zT",
  "IDaBt08C9Wf7lYr0eH",
  "lNjI9V5U1gMnsxt4Qr",
  "o9wPt0ii42GWeS7L7A"
];

function encodeUtf8ToBase64(value) {
  const normalized = encodeURIComponent(String(value || "")).replace(/%([0-9A-F]{2})/g, (_match, code) =>
    String.fromCharCode(Number.parseInt(code, 16))
  );
  return Buffer.from(normalized, "binary").toString("base64");
}

export function decodePlayerjsValue(value) {
  const source = String(value || "");
  if (!source.startsWith("#2")) return source;
  let payload = source.slice(2);
  for (let index = 4; index >= 0; index -= 1) {
    const marker = ":<:" + encodeUtf8ToBase64(decodeKeys[index]);
    payload = payload.split(marker).join("");
  }
  const binary = Buffer.from(payload, "base64").toString("binary");
  const encoded = binary.split("").map((char) => "%" + char.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  try { return decodeURIComponent(encoded); } catch { return ""; }
}

function normalizeUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function parseVariants(value) {
  const variants = [];
  for (const chunk of String(value || "").split(",").map((part) => part.trim()).filter(Boolean)) {
    const match = chunk.match(/^\[(\d+)\](https?:\/\/\S+)$/i);
    if (!match) continue;
    const url = normalizeUrl(match[2]);
    if (url) variants.push({ quality: Number(match[1]), url });
  }
  return variants.sort((a, b) => a.quality - b.quality);
}

export function getMovieTitle(playerData) {
  const message = playerData?.message || {};
  for (const key of ["title", "name", "rus_title", "orig_title"]) {
    if (typeof message[key] === "string" && message[key].trim()) return message[key].trim();
  }
  return "";
}

export function getMovieCandidates(playerData) {
  const translations = playerData?.message?.translations?.video;
  if (!translations || typeof translations !== "object") {
    throw new Error("Filmix player-data does not contain video translations");
  }
  const candidates = [];
  for (const [translationName, encoded] of Object.entries(translations)) {
    if (typeof encoded !== "string" || !encoded.startsWith("#2")) continue;
    const decoded = decodePlayerjsValue(encoded);
    if (!decoded || decoded.startsWith("http")) continue;
    const variants = parseVariants(decoded);
    if (variants.length) candidates.push({ translationName, variants });
  }
  return candidates;
}

export function chooseMovieVariant(candidates, { quality = "max", translation = "" } = {}) {
  const preferred = String(translation || "").trim().toLowerCase();
  const ordered = preferred
    ? [...candidates].sort((a, b) => Number(b.translationName.toLowerCase().includes(preferred)) - Number(a.translationName.toLowerCase().includes(preferred)))
    : candidates;
  const candidate = ordered[0];
  if (!candidate) return null;
  const requested = String(quality || "max").trim().toLowerCase();
  const sorted = [...candidate.variants].sort((a, b) => a.quality - b.quality);
  if (!sorted.length) return null;
  if (requested === "min" || requested === "low" || requested === "lowest") {
    return { candidate, variant: sorted[0] };
  }
  if (requested === "max" || requested === "best" || requested === "highest") {
    return { candidate, variant: sorted.at(-1) };
  }
  const number = Number.parseInt(requested, 10);
  if (!Number.isFinite(number) || number <= 0) return { candidate, variant: sorted.at(-1) };
  const exact = sorted.find((item) => item.quality === number);
  const lower = [...sorted].reverse().find((item) => item.quality < number);
  return { candidate, variant: exact || lower || sorted[0] };
}

export function listMovieOptions(playerData) {
  return getMovieCandidates(playerData).map((candidate) => ({
    translation: candidate.translationName,
    qualities: candidate.variants.map((variant) => variant.quality)
  }));
}

export function inferMimeType(mediaUrl) {
  const path = new URL(mediaUrl).pathname.toLowerCase();
  if (path.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (path.endsWith(".webm")) return "video/webm";
  if (path.endsWith(".mkv")) return "video/x-matroska";
  return "video/mp4";
}
