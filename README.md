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

## Development status

Initial repository scaffold. The first implementation milestone is:
1. Home Assistant add-on packaging and configuration.
2. LAN DLNA renderer discovery.
3. HTTP API for listing renderers and starting/stopping playback.
4. Filmix authentication, catalogue/search and stream integration.
5. Tessera UI plugin.

## Installation

This repository is intended to be added to Home Assistant as an add-on repository once the add-on is ready for installation. The add-on configuration is under `addon/filmix_dlna/`.

## Configuration

Credentials and cookies must be entered in the add-on options, not committed to Git. Never publish Filmix cookies, passwords, or playback tokens.
