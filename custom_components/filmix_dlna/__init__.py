"""Home Assistant services for the local Tessera Filmix DLNA add-on."""

import logging

import aiohttp
import voluptuous as vol

from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.typing import ConfigType

from .const import CONF_API_KEY, CONF_BASE_URL, DOMAIN

_LOGGER = logging.getLogger(__name__)

SEARCH_SCHEMA = vol.Schema({vol.Required("query"): str})

COMMAND_SCHEMA = vol.Schema(
    {
        vol.Required("command"): vol.In(
            [
                "search", "movie", "series", "devices", "discover",
                "play_movie", "play_episode", "pause", "resume", "stop", "status",
            ]
        ),
        vol.Optional("query"): str,
        vol.Optional("url"): str,
        vol.Optional("quality"): vol.Coerce(str),
        vol.Optional("translation"): str,
        vol.Optional("device_id"): str,
        vol.Optional("season"): vol.Coerce(int),
        vol.Optional("episode"): vol.Coerce(int),
    },
    extra=vol.ALLOW_EXTRA,
)


class FilmixClient:
    def __init__(self, hass: HomeAssistant, base_url: str, api_key: str) -> None:
        self.session = async_get_clientsession(hass)
        self.base_url = base_url.rstrip("/")
        self.headers = {"X-API-Key": api_key}

    async def request(self, method: str, path: str, *, params=None, payload=None):
        try:
            async with self.session.request(
                method,
                self.base_url + path,
                params=params,
                json=payload,
                headers=self.headers,
                timeout=aiohttp.ClientTimeout(total=35),
            ) as response:
                try:
                    body = await response.json(content_type=None)
                except (ValueError, aiohttp.ContentTypeError):
                    body = {"error": await response.text()}
                if response.status >= 400:
                    raise HomeAssistantError(
                        str(body.get("error", f"Filmix add-on returned HTTP {response.status}"))
                    )
                return body
        except (aiohttp.ClientError, TimeoutError) as err:
            raise HomeAssistantError(f"Cannot reach Filmix add-on: {err}") from err

    async def search(self, query: str):
        result = await self.request("GET", "/api/filmix/search", params={"q": query})
        return {"results": (result.get("results") or [])[:6]}

    async def command(self, data: dict):
        command = data["command"]
        url = data.get("url", "")
        _LOGGER.info("Filmix command dispatch: command=%s", command)
        if command in ("movie", "series", "play_movie", "play_episode"):
            _LOGGER.warning(
                "Filmix command received: command=%s url_length=%d url=%r",
                command, len(url), url
            )
        if command == "search":
            return await self.search(data.get("query", ""))
        if command == "movie":
            return await self.request("GET", "/api/filmix/movie", params={"url": url})
        if command == "series":
            return await self.request("GET", "/api/filmix/series", params={"url": url})
        if command == "devices":
            result = await self.request("POST", "/api/dlna/discover", payload={})
            devices = (result.get("devices") or [])[:8]
            _LOGGER.info("Filmix DLNA discovery completed: renderer_count=%d", len(devices))
            return {"devices": devices}
        if command == "discover":
            return await self.request("POST", "/api/dlna/discover", payload={})
        if command in ("play_movie", "play_episode"):
            selected = {
                "url": url,
                "quality": data.get("quality", "max"),
                "translation": data.get("translation", ""),
            }
            if command == "play_episode":
                selected["season"] = data.get("season", 1)
                selected["episode"] = data.get("episode", 1)
                resolved = await self.request("POST", "/api/filmix/play-episode", payload=selected)
            else:
                resolved = await self.request("POST", "/api/filmix/play", payload=selected)
            _LOGGER.info(
                "Filmix source resolved: quality=%s translation=%s mime_type=%s",
                resolved.get("quality", 0), resolved.get("translation", ""),
                resolved.get("mimeType", "video/mp4"),
            )
            played = await self.request(
                "POST",
                "/api/dlna/play",
                payload={
                    "deviceId": data.get("device_id", ""),
                    "mediaUrl": resolved["playbackUrl"],
                    "title": resolved.get("title", "Filmix"),
                    "mimeType": resolved.get("mimeType", "video/mp4"),
                },
            )
            _LOGGER.info(
                "Filmix DLNA play completed: ok=%s state=%s device=%s",
                bool(played.get("ok")), played.get("state", ""),
                (played.get("device") or {}).get("name", ""),
            )
            return {
                "ok": bool(played.get("ok")),
                "title": resolved.get("title", "Filmix"),
                "device": (played.get("device") or {}).get("name", ""),
                "quality": resolved.get("quality", 0),
                "translation": resolved.get("translation", ""),
                "state": played.get("state", ""),
            }
        if command in ("pause", "resume", "stop"):
            return await self.request(
                "POST", f"/api/dlna/{command}", payload={"deviceId": data.get("device_id", "")}
            )
        if command == "status":
            return await self.request(
                "GET", "/api/dlna/status", params={"deviceId": data.get("device_id", "")}
            )
        raise HomeAssistantError("Unsupported Filmix command")


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    return True


async def async_setup_entry(hass: HomeAssistant, entry) -> bool:
    client = FilmixClient(
        hass,
        entry.data[CONF_BASE_URL],
        entry.data[CONF_API_KEY],
    )
    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = client

    if not hass.services.has_service(DOMAIN, "command"):
        async def handle_command(call: ServiceCall):
            clients = hass.data.get(DOMAIN, {})
            if not clients:
                raise HomeAssistantError("Filmix DLNA is not configured")
            active = next(iter(clients.values()))
            return await active.command(dict(call.data))

        hass.services.async_register(
            DOMAIN,
            "command",
            handle_command,
            schema=COMMAND_SCHEMA,
            supports_response=SupportsResponse.ONLY,
        )

    if not hass.services.has_service(DOMAIN, "search"):
        async def handle_search(call: ServiceCall):
            clients = hass.data.get(DOMAIN, {})
            if not clients:
                raise HomeAssistantError("Filmix DLNA is not configured")
            active = next(iter(clients.values()))
            return await active.search(call.data["query"])

        hass.services.async_register(
            DOMAIN,
            "search",
            handle_search,
            schema=SEARCH_SCHEMA,
            supports_response=SupportsResponse.ONLY,
        )
    return True


async def async_unload_entry(hass: HomeAssistant, entry) -> bool:
    clients = hass.data.get(DOMAIN, {})
    clients.pop(entry.entry_id, None)
    if not clients:
        hass.services.async_remove(DOMAIN, "command")
        hass.services.async_remove(DOMAIN, "search")
        hass.data.pop(DOMAIN, None)
    return True
