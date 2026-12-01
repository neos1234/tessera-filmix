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

The controller fetches each renderer's UPnP device description from its LAN address and discovers its AVTransport control URL. SSDP and TV control traffic stay on the local network; the Filmix HTTP proxy setting is separate. The media URL must be reachable by the TV itself (not merely by the Tessera panel).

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

Still to implement: Filmix catalogue/search and media stream URLs, proxy configuration for Filmix requests, and the Tessera UI plugin. Hardware playback and renderer compatibility have not yet been tested.

## Installation

This repository is intended to be added to Home Assistant as an add-on repository once the add-on is ready for installation. The add-on configuration is under `addon/filmix_dlna/`. The current scaffold is not yet a complete playback add-on.

## Configuration

Credentials and cookies must be entered in the add-on options, not committed to Git. Never publish Filmix cookies, passwords, or playback tokens.
