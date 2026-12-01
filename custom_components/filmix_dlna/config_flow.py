from urllib.parse import urlparse

import aiohttp
import voluptuous as vol

from homeassistant import config_entries
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import CONF_API_KEY, CONF_BASE_URL, DOMAIN

STEP_USER_DATA_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_BASE_URL, default="http://homeassistant.local:8099"): str,
        vol.Required(CONF_API_KEY): str,
    }
)


async def validate_input(hass: HomeAssistant, data: dict) -> dict:
    parsed = urlparse(data[CONF_BASE_URL])
    if (parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password\n            or parsed.path not in ("", "/") or parsed.query or parsed.fragment):
        raise ValueError("invalid_url")
    base_url = data[CONF_BASE_URL].rstrip("/")
    session = async_get_clientsession(hass)
    async with session.get(
        f"{base_url}/api/dlna/devices",
        headers={"X-API-Key": data[CONF_API_KEY]},
        timeout=aiohttp.ClientTimeout(total=10),
    ) as response:
        if response.status == 401:
            raise ValueError("invalid_auth")
        if response.status >= 400:
            raise ValueError("cannot_connect")
        await response.json(content_type=None)
    return {"title": "Filmix DLNA"}


class FilmixDlnaConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        errors = {}
        if user_input is not None:
            try:
                info = await validate_input(self.hass, user_input)
                await self.async_set_unique_id(user_input[CONF_BASE_URL].rstrip("/"))
                self._abort_if_unique_id_configured()
                return self.async_create_entry(
                    title=info["title"],
                    data={
                        CONF_BASE_URL: user_input[CONF_BASE_URL].rstrip("/"),
                        CONF_API_KEY: user_input[CONF_API_KEY],
                    },
                )
            except ValueError as err:
                errors[str(err)] = str(err)
            except (aiohttp.ClientError, TimeoutError):
                errors["cannot_connect"] = "cannot_connect"

        return self.async_show_form(
            step_id="user",
            data_schema=STEP_USER_DATA_SCHEMA,
            errors=errors,
        )
