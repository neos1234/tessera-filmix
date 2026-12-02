import test from "node:test";
import assert from "node:assert/strict";
import { getMovieCandidates, chooseMovieVariant, decodePlayerjsValue } from "../src/filmix-player.js";

const keys = [
  "2owKDUoGzsuLNEyhNx",
  "19n1iKBr89ubskS5zT",
  "IDaBt08C9Wf7lYr0eH",
  "lNjI9V5U1gMnsxt4Qr",
  "o9wPt0ii42GWeS7L7A"
];

function encodePlayerjsValue(value) {
  const normalized = encodeURIComponent(String(value)).replace(/%([0-9A-F]{2})/g, (_match, code) =>
    String.fromCharCode(Number.parseInt(code, 16))
  );
  const base = Buffer.from(normalized, "binary").toString("base64");
  const markers = [keys[1], keys[0], ...keys.slice(2)].map((key) => {
    const encodedKey = Buffer.from(encodeURIComponent(key).replace(/%([0-9A-F]{2})/g, (_m, code) =>
      String.fromCharCode(Number.parseInt(code, 16))
    ), "binary").toString("base64");
    return ":<:" + encodedKey;
  }).join("");
  return "#2" + base + markers;
}

test("parses Filmix PlayerJS qualities with p suffix", async () => {
  const playerData = {
    message: {
      translations: {
        video: {
          "Дубляж": encodePlayerjsValue(
            "[480p]https://cdn.example/movie-480.mp4,[720p]https://cdn.example/movie-720.mp4,[1080p]https://cdn.example/movie-1080.mp4"
          )
        }
      }
    }
  };

  const candidates = await getMovieCandidates(playerData);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].variants.map((item) => item.quality), [480, 720, 1080]);
  assert.equal(
    chooseMovieVariant(candidates, { quality: "max" }).variant.url,
    "https://cdn.example/movie-1080.mp4"
  );
});


test("resolves a Filmix #2 manifest and extracts movie qualities", async () => {
  const manifestUrl = "https://filmix.my/pl/test-movie.txt";
  const file = "[480p]https://cdn.example/movie-480.mp4,[1080p]https://cdn.example/movie-1080.mp4,[4K UHD]https://cdn.example/movie-2160.mp4";
  const playerData = {
    message: { translations: { video: { "Оригинал": encodePlayerjsValue(manifestUrl) } } }
  };
  let requested = "";
  const candidates = await getMovieCandidates(playerData, async (url) => {
    requested = url;
    return encodePlayerjsValue(JSON.stringify([{ title: "Movie", file }]));
  });
  assert.equal(requested, manifestUrl);
  assert.deepEqual(candidates[0].variants.map((item) => item.quality), [480, 1080, 2160]);
  assert.equal(
    chooseMovieVariant(candidates, { quality: "max" }).variant.url,
    "https://cdn.example/movie-2160.mp4"
  );
});

test("supports a split Filmix garbage marker", () => {
  const value = "https://filmix.my/pl/split.txt";
  const base = Buffer.from(value).toString("base64");
  const marker = Buffer.from(keys[1]).toString("base64");
  const splitAt = 12;
  const otherMarkers = [keys[0], ...keys.slice(2)]
    .map((key) => Buffer.from(key).toString("base64")).join("");
  const encoded = "#2" + marker.slice(0, splitAt) + base +
    marker.slice(splitAt) + otherMarkers;
  assert.equal(decodePlayerjsValue(encoded), value);
});
