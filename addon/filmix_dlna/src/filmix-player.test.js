import test from "node:test";
import assert from "node:assert/strict";
import {
  decodePlayerjsValue,
  getMovieCandidates,
  chooseMovieVariant,
  listMovieOptions,
  inferMimeType
} from "./filmix-player.js";

const decoderKeys = [
  "2owKDUoGzsuLNEyhNx",
  "19n1iKBr89ubskS5zT",
  "IDaBt08C9Wf7lYr0eH",
  "lNjI9V5U1gMnsxt4Qr",
  "o9wPt0ii42GWeS7L7A"
];

function encodePlayerjsValue(value) {
  const payload = Buffer.from(value, "utf8").toString("base64");
  const markers = decoderKeys.map((key) => Buffer.from(key, "utf8").toString("base64"));
  return "#2" + payload + markers.join("");
}

function playerData(video) {
  return { message: { title: "Test film", translations: { video } } };
}

test("decodes a Filmix #2 value and extracts a direct CDN URL", async () => {
  const source = "[1080p]https://cdn.example/movie-1080.mp4,[720p]https://cdn.example/movie-720.mp4";
  assert.equal(decodePlayerjsValue(encodePlayerjsValue(source)), source);

  const candidates = await getMovieCandidates(
    playerData({ "Original": encodePlayerjsValue(source) }),
    async () => { throw new Error("manifest should not be requested"); }
  );
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].translationName, "Original");
  assert.deepEqual(candidates[0].variants.map((item) => item.quality), [720, 1080]);
  assert.equal(candidates[0].variants[1].url, "https://cdn.example/movie-1080.mp4");
});

test("resolves a decoded manifest URL and extracts its CDN variants", async () => {
  const manifestUrl = "https://filmix.example/manifest/123.txt";
  let requested = "";
  const candidates = await getMovieCandidates(
    playerData({ "Dub": encodePlayerjsValue(manifestUrl) }),
    async (url) => {
      requested = url;
      return JSON.stringify([{ file: "[480p]https://cdn.example/480.mp4,[1080p]https://cdn.example/1080.mp4" }]);
    }
  );
  assert.equal(requested, manifestUrl);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].variants.map((item) => item.quality), [480, 1080]);
});

test("lists all translations and available qualities", async () => {
  const options = await listMovieOptions(playerData({
    "Dub A": encodePlayerjsValue("[720p]https://cdn.example/a.mp4"),
    "Dub B": encodePlayerjsValue("[1080p]https://cdn.example/b.mp4,[2160p]https://cdn.example/b-4k.mp4")
  }), async () => "");
  assert.deepEqual(options, [
    {
      translation: "Dub A",
      qualities: [720],
      streams: [{ quality: 720, url: "https://cdn.example/a.mp4" }]
    },
    {
      translation: "Dub B",
      qualities: [1080, 2160],
      streams: [
        { quality: 1080, url: "https://cdn.example/b.mp4" },
        { quality: 2160, url: "https://cdn.example/b-4k.mp4" }
      ]
    }
  ]);
});

test("selects exact, maximum, minimum and nearest available quality", () => {
  const candidates = [{
    translationName: "Dub",
    variants: [
      { quality: 480, url: "https://cdn.example/480.mp4" },
      { quality: 720, url: "https://cdn.example/720.mp4" },
      { quality: 1080, url: "https://cdn.example/1080.mp4" }
    ]
  }];
  assert.equal(chooseMovieVariant(candidates, { quality: "1080", translation: "Dub" }).variant.quality, 1080);
  assert.equal(chooseMovieVariant(candidates, { quality: "max" }).variant.quality, 1080);
  assert.equal(chooseMovieVariant(candidates, { quality: "min" }).variant.quality, 480);
  assert.equal(chooseMovieVariant(candidates, { quality: "900" }).variant.quality, 720);
  assert.equal(chooseMovieVariant(candidates, { quality: "240" }).variant.quality, 480);
});

test("prefers the requested translation and safely falls back when absent", () => {
  const candidates = [
    { translationName: "Dub A", variants: [{ quality: 720, url: "https://cdn.example/a.mp4" }] },
    { translationName: "Dub B", variants: [{ quality: 1080, url: "https://cdn.example/b.mp4" }] }
  ];
  assert.equal(chooseMovieVariant(candidates, { translation: "Dub B" }).candidate.translationName, "Dub B");
  assert.equal(chooseMovieVariant(candidates, { translation: "missing" }).candidate.translationName, "Dub A");
});

test("infers common media MIME types", () => {
  assert.equal(inferMimeType("https://cdn.example/movie.mp4"), "video/mp4");
  assert.equal(inferMimeType("https://cdn.example/movie.mkv"), "video/x-matroska");
  assert.equal(inferMimeType("https://cdn.example/movie.webm"), "video/webm");
  assert.equal(inferMimeType("https://cdn.example/movie.m3u8"), "application/vnd.apple.mpegurl");
});
