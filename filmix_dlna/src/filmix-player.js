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

// Decoder adapted from the MIT-licensed n0madic/go-filmix site decoder.
function removeGarbageChunk(source, chunk) {
  const direct = source.indexOf(chunk);
  if (direct >= 0) return source.slice(0, direct) + source.slice(direct + chunk.length);
  const floor = Math.max(4, Math.floor(chunk.length / 4));
  for (let length = chunk.length - 1; length >= floor; length -= 1) {
    const prefix = chunk.slice(0, length);
    const suffix = chunk.slice(length);
    const prefixAt = source.indexOf(prefix);
    if (prefixAt < 0) continue;
    const suffixAtRelative = source.indexOf(suffix, prefixAt + prefix.length);
    if (suffixAtRelative < 0) continue;
    const suffixAt = suffixAtRelative;
    return source.slice(0, prefixAt) +
      source.slice(prefixAt + prefix.length, suffixAt) +
      source.slice(suffixAt + suffix.length);
  }
  return null;
}

export function decodePlayerjsValue(value) {
  const source = String(value || "");
  if (!source.startsWith("#2")) return source;
  let payload = source.slice(2).replace(/:\s*<:/g, "");
  // Match the observed Filmix marker-removal order from go-filmix.
  for (const index of [1, 0, 2, 3, 4]) {
    const marker = encodeUtf8ToBase64(decodeKeys[index]);
    payload = removeGarbageChunk(payload, marker);
    if (payload === null) return "";
  }
  payload = payload.replace(/\s+/g, "");
  if (payload.length % 4) payload += "=".repeat(4 - payload.length % 4);
  try {
    const decoded = Buffer.from(payload, "base64");
    if (decoded.some((byte) => (byte < 0x20 && ![9, 10, 13].includes(byte)) || byte === 0x7f)) return "";
    return decoded.toString("utf8");
  } catch {
    return "";
  }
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
  const pattern = /\[([^\]]+)\](https?:\/\/[^,\s]+)/gi;
  for (const match of String(value || "").matchAll(pattern)) {
    const label = match[1].trim().toUpperCase();
    const quality = label.includes("4K") || label.includes("UHD")
      ? 2160
      : Number.parseInt(label, 10);
    if (!Number.isFinite(quality) || quality <= 0) continue;
    const url = normalizeUrl(match[2]);
    if (url) variants.push({ quality, url });
  }
  return [...new Map(variants.map((item) => [item.quality, item])).values()]
    .sort((a, b) => a.quality - b.quality);
}

function parseMovieManifest(payload) {
  let manifest;
  try { manifest = JSON.parse(payload); } catch {
    throw new Error("Filmix movie manifest is not valid JSON");
  }
  const entries = Array.isArray(manifest) ? manifest : [manifest];
  const entry = entries.find((item) => item && typeof item.file === "string");
  if (!entry) throw new Error("Filmix movie manifest has no playable file entry");
  return parseVariants(entry.file);
}

export function getMovieTitle(playerData) {
  const message = playerData?.message || {};
  for (const key of ["title", "name", "rus_title", "orig_title"]) {
    if (typeof message[key] === "string" && message[key].trim()) return message[key].trim();
  }
  return "";
}

export async function getMovieCandidates(playerData, fetchManifest) {
  const translations = playerData?.message?.translations?.video;
  if (!translations || typeof translations !== "object") {
    throw new Error("Filmix player-data does not contain video translations");
  }
  const candidates = [];
  for (const [translationName, encoded] of Object.entries(translations)) {
    if (typeof encoded !== "string" || !encoded.startsWith("#2")) continue;
    const decoded = decodePlayerjsValue(encoded).trim();
    if (!decoded) continue;
    let variants = parseVariants(decoded);
    if (!variants.length) {
      const manifestUrl = normalizeUrl(decoded);
      if (!manifestUrl || typeof fetchManifest !== "function") continue;
      let manifest = await fetchManifest(manifestUrl);
      if (String(manifest).trim().startsWith("#2")) {
        manifest = decodePlayerjsValue(String(manifest).trim());
      }
      if (!manifest) continue;
      variants = parseMovieManifest(manifest);
    }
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

export async function listMovieOptions(playerData, fetchManifest) {
  const candidates = await getMovieCandidates(playerData, fetchManifest);
  if (!Array.isArray(candidates)) {
    throw new Error("Filmix movie candidate parser returned a non-array result: " +
      (candidates === null ? "null" : typeof candidates));
  }
  return candidates.map((candidate, index) => {
    if (!candidate || !Array.isArray(candidate.variants)) {
      throw new Error("Filmix movie candidate has no variants array at index " + index);
    }
    return {
      translation: String(candidate.translationName || ""),
      qualities: candidate.variants.map((variant) => variant.quality),
      streams: candidate.variants.map((variant) => ({
        quality: variant.quality,
        url: variant.url
      }))
    };
  });
}


function parseSeriesPlaylist(playlist) {
  if (!Array.isArray(playlist)) return [];
  const seasons = new Map();
  for (const seasonEntry of playlist) {
    const seasonMatch = String(seasonEntry?.title || seasonEntry?.name || "").match(/(\d+)/);
    const seasonFolders = Array.isArray(seasonEntry?.folder) ? seasonEntry.folder : [];
    for (const episodeEntry of seasonFolders) {
      const idMatch = String(episodeEntry?.id || "").match(/^s0*(\d+)e0*(\d+)$/i);
      if (!idMatch) continue;
      const season = Number(idMatch[1]);
      const episode = Number(idMatch[2]);
      const variants = parseVariants(episodeEntry.file);
      if (!variants.length) continue;
      if (!seasons.has(season)) seasons.set(season, new Map());
      seasons.get(season).set(episode, variants);
    }
    if (!seasonFolders.length && seasonMatch) continue;
  }
  return [...seasons.entries()].sort((a, b) => a[0] - b[0]).map(([season, episodes]) => ({
    season,
    episodes: [...episodes.entries()].sort((a, b) => a[0] - b[0]).map(([episode, variants]) => ({
      episode,
      qualities: variants.map((item) => item.quality)
    }))
  }));
}

async function fetchSeriesPlaylists(playerData, fetchImpl = fetch) {
  const translations = playerData?.message?.translations?.video;
  if (!translations || typeof translations !== "object") {
    throw new Error("Filmix player-data does not contain video translations");
  }
  const playlists = [];
  for (const [translationName, encoded] of Object.entries(translations)) {
    if (typeof encoded !== "string" || !encoded.startsWith("#2")) continue;
    const playlistUrl = normalizeUrl(decodePlayerjsValue(encoded));
    if (!playlistUrl) continue;
    const response = await fetchImpl(playlistUrl, {
      headers: {
        Accept: "text/plain,application/json,*/*",
        "User-Agent": "Mozilla/5.0"
      },
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) continue;
    let payload = await response.text();
    if (payload.startsWith("#2")) payload = decodePlayerjsValue(payload);
    let playlist;
    try { playlist = JSON.parse(payload); } catch { continue; }
    playlists.push({ translationName, playlist, seasons: parseSeriesPlaylist(playlist) });
  }
  return playlists;
}

export async function getSeriesOptions(playerData, fetchImpl = fetch) {
  const playlists = await fetchSeriesPlaylists(playerData, fetchImpl);
  return playlists.map((item) => ({
    translation: item.translationName,
    seasons: item.seasons
  }));
}

export async function resolveSeriesEpisode(playerData, {
  season,
  episode,
  quality = "max",
  translation = ""
} = {}, fetchImpl = fetch) {
  const playlists = await fetchSeriesPlaylists(playerData, fetchImpl);
  const preferred = String(translation || "").trim().toLowerCase();
  const ordered = preferred
    ? [...playlists].sort((a, b) => Number(b.translationName.toLowerCase().includes(preferred)) - Number(a.translationName.toLowerCase().includes(preferred)))
    : playlists;
  for (const item of ordered) {
    for (const seasonEntry of item.playlist) {
      const folders = Array.isArray(seasonEntry?.folder) ? seasonEntry.folder : [];
      for (const episodeEntry of folders) {
        const idMatch = String(episodeEntry?.id || "").match(/^s0*(\d+)e0*(\d+)$/i);
        if (!idMatch || Number(idMatch[1]) !== Number(season) || Number(idMatch[2]) !== Number(episode)) continue;
        const variants = parseVariants(episodeEntry.file);
        const selected = chooseMovieVariant([{ translationName: item.translationName, variants }], { quality });
        if (selected?.variant?.url) {
          return {
            translation: item.translationName,
            variant: selected.variant
          };
        }
      }
    }
  }
  return null;
}

export function inferMimeType(mediaUrl) {
  const path = new URL(mediaUrl).pathname.toLowerCase();
  if (path.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (path.endsWith(".webm")) return "video/webm";
  if (path.endsWith(".mkv")) return "video/x-matroska";
  return "video/mp4";
}
