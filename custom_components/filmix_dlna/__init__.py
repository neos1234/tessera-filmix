"""Home Assistant services for the local Tessera Filmix DLNA add-on."""

import logging
import time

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
        vol.Optional("playback_url"): str,
        vol.Optional("playback_mime_type"): str,
        vol.Optional("title"): str,
        vol.Optional("quality"): vol.Coerce(str),
        vol.Optional("translation"): str,
        vol.Optional("renderer_id"): str,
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
        started = time.monotonic()
        _LOGGER.debug("Filmix HTTP request start: method=%s path=%s params=%s payload_keys=%s",
                      method, path, sorted((params or {}).keys()), sorted((payload or {}).keys()))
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
                _LOGGER.debug("Filmix HTTP response: method=%s path=%s status=%s elapsed_ms=%d",
                              method, path, response.status, int((time.monotonic() - started) * 1000))
                if response.status >= 400:
                    _LOGGER.error("Filmix HTTP error: method=%s path=%s status=%s body=%s",
                                  method, path, response.status, body)
                    raise HomeAssistantError(
                        str(body.get("error", f"Filmix add-on returned HTTP {response.status}"))
                    )
                return body
        except (aiohttp.ClientError, TimeoutError) as err:
            _LOGGER.exception("Filmix HTTP transport failure: method=%s path=%s elapsed_ms=%d",
                              method, path, int((time.monotonic() - started) * 1000))
            raise HomeAssistantError(f"Cannot reach Filmix add-on: {err}") from err

    async def search(self, query: str):
        result = await self.request("GET", "/api/filmix/search", params={"q": query})
        return {"results": (result.get("results") or [])[:6]}

    async def command(self, data: dict):
        command = data["command"]
        url = data.get("url", "")
        _LOGGER.info(
            "Filmix command dispatch: command=%s url_length=%d quality=%s translation=%s renderer_id=%s season=%s episode=%s",
            command, len(url), data.get("quality", "<default>"),
            data.get("translation", "<default>"), data.get("renderer_id", "<none>"),
            data.get("season", "<none>"), data.get("episode", "<none>"),
        )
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
            _LOGGER.info("Filmix playback pipeline started: command=%s", command)
            selected = {
                "url": url,
                "quality": data.get("quality", "max"),
                "translation": data.get("translation", ""),
            }
            _LOGGER.info("Filmix playback step 1/3: resolving source; quality=%s translation=%s",
                         selected["quality"], selected["translation"] or "<default>")
            if command == "play_episode":
                selected["season"] = data.get("season", 1)
                selected["episode"] = data.get("episode", 1)
                resolved = await self.request("POST", "/api/filmix/play-episode", payload=selected)
            else:
                resolved = await self.request("POST", "/api/filmix/resolve", payload=selected)
            source_url = resolved.get("sourceUrl") or resolved.get("playbackUrl")
            if not source_url:
                raise HomeAssistantError("Filmix did not return a playable source URL")
            _LOGGER.info(
                "Filmix playback step 2/3: original source resolved; quality=%s translation=%s mime_type=%s source_host=%s",
                resolved.get("quality", 0), resolved.get("translation", ""),
                resolved.get("mimeType", "video/mp4"),
                source_url.split("/", 3)[2] if "://" in source_url else "<invalid>",
            )
            renderer_id = (
                data.get("renderer_id")
                or data.get("device_id")
                or data.get("deviceId")
                or ""
            )
            if not renderer_id:
                raise HomeAssistantError(
                    "No DLNA renderer ID received; update the Tessera Filmix component and select the TV again"
                )
            _LOGGER.info(
                "Filmix playback step 3/3: sending original source URL directly to DLNA renderer; renderer_id=%s",
                renderer_id,
            )
            played = await self.request(
                "POST",
                "/api/dlna/play",
                payload={
                    "deviceId": renderer_id,
                    "mediaUrl": source_url,
                    "title": resolved.get("title", "Filmix"),
                    "mimeType": resolved.get("mimeType", "video/mp4"),
                },
            )
            _LOGGER.info(
                "Filmix playback pipeline completed: ok=%s state=%s device=%s",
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
        renderer_id = (
            data.get("renderer_id")
            or data.get("device_id")
            or data.get("deviceId")
            or ""
        )
        if command in ("pause", "resume", "stop"):
            return await self.request(
                "POST", f"/api/dlna/{command}", payload={"deviceId": renderer_id}
            )
        if command == "status":
            return await self.request(
                "GET", "/api/dlna/status", params={"deviceId": renderer_id}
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
            _LOGGER.info("Filmix HA service handler entered: command=%s data_keys=%s",
                         call.data.get("command", "<missing>"), sorted(call.data.keys()))
            try:
                result = await active.command(dict(call.data))
                if not isinstance(result, dict):
                    raise HomeAssistantError(
                        f"Filmix command returned an invalid response type: {type(result).__name__}"
                    )
                _LOGGER.info("Filmix HA service handler completed: command=%s result_keys=%s",
                             call.data.get("command", "<missing>"), sorted(result.keys()))
                return result
            except Exception:
                _LOGGER.exception("Filmix HA service handler failed: command=%s",
                                  call.data.get("command", "<missing>"))
                raise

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
