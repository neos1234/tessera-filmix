import test from "node:test";
import assert from "node:assert/strict";
import { getMovieCandidates, chooseMovieVariant } from "../src/filmix-player.js";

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
  const markers = [...keys].reverse().map((key) => {
    const encodedKey = Buffer.from(encodeURIComponent(key).replace(/%([0-9A-F]{2})/g, (_m, code) =>
      String.fromCharCode(Number.parseInt(code, 16))
    ), "binary").toString("base64");
    return ":<:" + encodedKey;
  }).join("");
  return "#2" + base + markers;
}

test("parses Filmix PlayerJS qualities with p suffix", () => {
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

  const candidates = getMovieCandidates(playerData);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].variants.map((item) => item.quality), [480, 720, 1080]);
  assert.equal(
    chooseMovieVariant(candidates, { quality: "max" }).variant.url,
    "https://cdn.example/movie-1080.mp4"
  );
});
