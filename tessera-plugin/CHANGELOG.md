# Changelog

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
- Lower the required plugin API to 0.24; Filmix uses no API features introduced after 0.24, allowing the stable Tessera app to build it.


## 0.1.6 - 2026-12-01
- Target Tessera firmware 0.69.0 (plugin API 0.29); remove the redundant ESPHome minimum that blocked older screen profiles.


## 0.1.5 - 2026-12-01
- Allow rediscovering DLNA renderers from the device selector when none are found.
- Clear the previous search when returning from playback to start a new search.


## 0.1.4 - 2026-12-01
- Improve keyboard spacing for compact screens.

## 0.1.3 - 2026-12-01
- Pause, resume and stop playback from the Tessera screen.

## 0.1.2 - 2026-12-01
- Search with the Russian or English on-screen keyboard.
- The card supports movie and series episode selection.

## 0.1.1 - 2026-12-01
- Select a season and episode of a series, as well as a movie.
- Cycle through voice translations, quality and discovered DLNA renderers before playback.

## 0.1.0 - 2026-12-01
- First beta: search Filmix, select a movie translation and quality, choose a DLNA renderer and start playback through Home Assistant.
