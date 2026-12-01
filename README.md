# Filmix for Tessera

Browse Filmix from a Tessera screen and send playback to a DLNA television or projector. The screen does not open Filmix or decode the video: Home Assistant handles Filmix authentication and source resolution, then the local add-on proxies the media stream to the selected DLNA renderer.

## Requirements

- Tessera with plugin support and a board profile that builds successfully with the current plugin API.
- The Tessera Filmix add-on from this repository, running on Home Assistant OS with host networking.
- The custom Home Assistant integration in `custom_components/filmix_dlna`.
- A Filmix account configured in the add-on options.
- An API key configured in the add-on options.
- A TV or projector supporting DLNA AVTransport on the same LAN as Home Assistant.

## Set up

### 1. Install the Home Assistant add-on

Install the Tessera Filmix add-on from this repository and configure its Filmix login/password, API key and `public_base_url`.

### 2. Install the Home Assistant integration through HACS

1. Open **HACS → Integrations**.
2. Open the menu in the upper-right corner and choose **Custom repositories**.
3. Add `https://github.com/neos1234/tessera-filmix` and select category **Integration**.
4. Find **Filmix DLNA** in HACS and install it.
5. Restart Home Assistant.

If HACS does not show the integration immediately, reload the HACS integrations list.

### 3. Configure the integration

1. Open **Settings → Devices & services → Add integration**.
2. Search for **Filmix DLNA**.
3. Enter the add-on URL (for example `http://192.168.1.99:8099`) and the same API key configured in the add-on.

### 4. Install the Tessera plugin

In Tessera open **Plugins → Add with a link** and add `https://github.com/neos1234/tessera-filmix`. Install the Filmix plugin on the screen, build the firmware, then add the Filmix tile to a page.

The API key is stored by Home Assistant in the integration config entry. It is not compiled into the screen firmware and is never sent to Filmix.
## Use

Tap the Filmix tile. Search with the Russian or English on-screen keyboard, choose a movie or series, cycle through voice translation, season/episode (for series), quality and discovered DLNA renderers, then tap Play. If no TV is found, tap the TV row to retry DLNA discovery. After playback starts, use the Pause, Resume and Stop rows on the screen. Choosing New Search clears the previous query. The integration calls the add-on through the local network. Filmix requests and upstream media use the configured HTTP proxy; SSDP, UPnP and the TV's connection to the local stream remain on the LAN.

## Privacy

Filmix receives requests needed to authenticate the account, search titles and resolve playback sources. The selected video host receives the media requests made by the add-on. The Tessera screen itself sends commands only to Home Assistant; the API key remains in Home Assistant. The DLNA renderer receives a temporary local playback URL and does not receive Filmix cookies.

## Limitations

This is an early beta. Movie and series selection, voice/quality selection and transport controls are implemented. Actual Filmix account compatibility, renderer behaviour and the complete firmware build still need testing on the target hardware. The Tessera plugin has not yet been built on the JC4880P443C hardware; actual screen support depends on the board profile available in your Tessera installation.
