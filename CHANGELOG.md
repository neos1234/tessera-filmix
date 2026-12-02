# Changelog

## 0.4.25 - 2026-12-02
- Home Assistant integration version: 0.1.3.
- Send the original Filmix CDN source URL directly to the selected DLNA renderer for movies and episodes instead of routing playback through the add-on proxy.


## Add-on 0.4.24 - 2026-12-02
- Fix movie-options logging to use the normalized qualities array instead of the removed streams field, preventing movie-card lookup failures.


## 0.1.18 - 2026-12-02
- Stop sending long proxy URLs through the Tessera response channel; resolve the selected movie stream in the add-on when Play is pressed.

## 0.1.17 - 2026-12-02
- Reduce movie playback command payload by omitting the Filmix page URL when a resolved stream URL is already available.

## 0.1.16 - 2026-12-02
- Fix C++ compilation with the current Tessera plugin API: `plugin_id()` returns `const char*`, not `std::string`.


## 0.1.15 - 2026-12-02
- Add INFO-level diagnostics for Filmix plugin setup, tile taps, card opening and touch coordinates.

## 0.1.14 - 2026-12-02
- Resolve and cache per-quality Filmix stream proxy URLs when opening a movie card; reuse the selected URL for DLNA playback.

## 0.1.13 - 2026-12-02
- Add detailed playback tap, request, response-routing and pending-request diagnostics.

## 0.1.12 - 2026-12-02
- Reuse in-flight DLNA discovery requests instead of overwriting their reply IDs.
- Log DLNA discovery request IDs and renderer counts.

## 0.1.11 - 2026-12-02
- Automatically discover DLNA renderers and resume a pending playback request when the device list is empty.

## 0.1.10 - 2026-12-02
- Log Filmix playback button presses, request submission IDs and Home Assistant playback responses.
- Distinguish an unsent playback command from a playback failure returned by Home Assistant.

## 0.1.9 - 2026-12-02
- Detect movies, series, animated movies and animated series from Filmix URL paths before requesting playback options.
- Avoid trying series lookup for known movie URLs and movie lookup for known series URLs.

## 0.1.8 - 2026-12-02
- Add the ESPHome component schema required to load Filmix from the plugin repository.

## 0.1.7
- Lower the required plugin API to 0.24 so the stable Tessera app can build the plugin.

## 0.1.6 - 2026-12-01
- Target Tessera firmware 0.69.0 (plugin API 0.29).

## 0.1.5 - 2026-12-01
- Allow rediscovering DLNA renderers and clear the previous search when starting a new one.

## 0.1.4 - 2026-12-01
- Improve keyboard spacing for compact screens.

## 0.1.3 - 2026-12-01
- Add pause, resume and stop playback controls.

## 0.1.2 - 2026-12-01
- Add Russian and English search keyboards and movie/series episode selection.

## 0.1.1 - 2026-12-01
- Add season/episode, voice, quality and DLNA renderer selection.

## 0.1.0 - 2026-12-01
- First beta: search Filmix and start DLNA playback through Home Assistant.
