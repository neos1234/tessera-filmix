# Tessera Filmix DLNA

Filmix catalogue and DLNA playback service for Tessera touch panels, packaged as a Home Assistant OS add-on.

## Target setup

- Home Assistant OS on Raspberry Pi
- TV / projector and Home Assistant on the same LAN
- Tessera panel (JC4880P443C) as the touch-screen remote
- Filmix API integration based on https://github.com/Alexandr-Kravchuk/filmix

## Architecture

Tessera UI -> local HTTP API -> Filmix provider -> local media proxy -> UPnP/DLNA renderer.

The add-on runs with host networking so SSDP multicast discovery can reach TVs and projectors on the LAN. The renderer fetches the media URL; the Tessera panel does not decode video.

## DLNA control API

All endpoints below except `/api/health` require the configured API key in the `X-API-Key` header (or `Authorization: Bearer ...`).

- `POST /api/dlna/discover` — start SSDP discovery.
- `GET /api/dlna/devices` — list discovered renderers and AVTransport support.
- `POST /api/dlna/play` — body: `{ "deviceId": "...", "mediaUrl": "http://...", "title": "...", "mimeType": "video/mp4" }`; sends `SetAVTransportURI` and then `Play`.
- `POST /api/dlna/pause` — body: `{ "deviceId": "..." }` (deviceId optional when a session is active).
- `POST /api/dlna/resume` — resumes playback.
- `POST /api/dlna/stop` — stops playback.
- `GET /api/dlna/status?deviceId=...` — reads UPnP transport state.

The controller fetches each renderer's UPnP device description from its LAN address and discovers its AVTransport control URL. SSDP and TV control traffic stay on the local network; the HTTP proxy is used only for Filmix and upstream media HTTP requests. The media URL must be reachable by the TV itself (not merely by the Tessera panel).

## Filmix catalogue and playback API

All control endpoints require the add-on API key. The media stream URL is the exception: it contains a cryptographically random, time-limited bearer token so a TV can request the video without custom headers.

- `GET /api/filmix/search?q=matrix` — search Filmix and return matching movie/series page URLs.
- `GET /api/filmix/movie?url=<filmix-page-url>` — return a movie title, voice translations and quality options.
- `GET /api/filmix/series?url=<filmix-page-url>` — return series translations, seasons, episodes and available qualities.
- `POST /api/filmix/play` — body: `{ "url": "https://filmix.../123-title.html", "quality": "max", "translation": "..." }`; resolves a movie source and returns a local `playbackUrl`.
- `POST /api/filmix/play-episode` — body: `{ "url": "https://filmix.../123-title.html", "season": 1, "episode": 2, "quality": "max", "translation": "..." }`; returns a local stream URL for a series episode.
- `GET /api/filmix/stream/<token>` — streams the selected source to the renderer and forwards HTTP Range requests. Tokens expire after 30 minutes.

To start playback, pass the returned `playbackUrl` to `POST /api/dlna/play` together with the selected `deviceId` and title. The TV accesses the add-on's LAN address directly. The add-on keeps Filmix cookies server-side and does not send them to unrelated media hosts.

The current Filmix search uses the site's DLE search page and extracts standard Filmix movie/series links. If Filmix changes its markup or requires an anti-bot challenge, search/authentication may need adjustment. Source decoding follows the PlayerJS format used by the companion Filmix API project. Set `public_base_url` in the add-on options to the Home Assistant host LAN address and add-on port (for example `http://192.168.1.20:8099`) so the TV receives a reachable stream URL. Leave it empty only if the API request's Host header is already the direct LAN add-on address.

## HTTP proxy

The add-on routes Filmix authentication, search, player-data requests, series playlist requests and upstream media streaming through the configured HTTP proxy. Set `http_proxy` to `http://192.168.1.139:10808`. This is an HTTP proxy URL; SOCKS5 is not used. Local SSDP multicast, UPnP control requests and the TV-to-add-on media connection remain direct on the LAN.

## Tessera screen plugin

The Tessera plugin and Home Assistant integration are included in this repository:

- Tessera plugin folder: [`tessera-plugin/`](https://github.com/neos1234/tessera-filmix/tree/main/tessera-plugin)
- Home Assistant integration: [`custom_components/filmix_dlna/`](https://github.com/neos1234/tessera-filmix/tree/main/custom_components/filmix_dlna)

Install the integration by copying `custom_components/filmix_dlna` into `/config/custom_components/filmix_dlna`, then restart Home Assistant. Add **Filmix DLNA** under Settings → Devices & services and enter the add-on URL (for example `http://192.168.1.20:8099`) plus the same API key configured in the add-on.

In Tessera, choose Plugins → Add with a link and add:
`https://github.com/neos1234/tessera-filmix/tree/main/tessera-plugin`

Install the plugin on the screen, build the firmware, then add the Filmix tile to a page. The plugin uses the Home Assistant service `filmix_dlna.command`; the API key remains in the integration and is not embedded in screen firmware.

The first beta provides Filmix search, movie and series episode selection, voice/quality selection, DLNA renderer selection, playback and Pause/Resume/Stop controls. End-to-end hardware verification is still pending. The JC4880P443C board profile must be supported by the installed Tessera version for the firmware build to succeed.

## Filmix account authentication

The add-on uses Filmix username/password authentication. Enter credentials in the add-on configuration page; they are passed to the backend as environment variables and are never sent to the Tessera browser UI. Set a long random `api_key` in the same options page: every control endpoint requires it in the `X-API-Key` header or as a Bearer token. `/api/health` is the only unauthenticated endpoint.

- `GET /api/filmix/status` — reports whether credentials are configured and whether an in-memory session is active.
- `POST /api/filmix/authenticate` — performs a fresh login against the configured Filmix base URL.
- Authentication cookies are held in memory only. Restarting the add-on clears the session and a new login is required.
- The API never returns the password or session cookies.

A successful login is confirmed by Filmix issuing both `dle_user_id` and `dle_password` session cookies. Some Filmix domains may present an anti-bot challenge or block automated login; in that case the add-on will report that authentication could not be confirmed. Do not paste credentials or cookies into GitHub issues.

## Development status

Implemented in the current scaffold:
1. Home Assistant add-on packaging and configuration.
2. SSDP discovery and UPnP device description parsing.
3. AVTransport SetAVTransportURI, Play, Pause, Stop, Resume and GetTransportInfo.
4. Filmix username/password authentication endpoint.
5. API-key protection for local control endpoints.

Implemented: Filmix DLE search, movie source/quality discovery, series season/episode discovery, temporary local stream URLs with HTTP Range proxying, HTTP proxy support for Filmix and media upstream requests, UPnP AVTransport control, a Home Assistant service integration, and a Tessera screen plugin for movie/series search, episode selection, DLNA casting and transport controls. Still to implement: end-to-end hardware verification. The plugin and renderer have not yet been tested on the JC4880P443C.

## Installation

This repository contains the Home Assistant add-on, the `filmix_dlna` custom integration and the Tessera screen plugin. Treat the current release as beta until the automated checks and a real playback test on the target panel and TV have passed.

## Configuration

Set `public_base_url` to the LAN address the TV can reach, for example `http://192.168.1.20:8099`. Credentials and cookies must be entered in the add-on options, not committed to Git. Never publish Filmix cookies, passwords, or playback tokens.
