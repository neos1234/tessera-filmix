#!/usr/bin/with-contenv bashio
set -e

export PORT=8099
export FILMIX_BASE_URL="$(bashio::config 'filmix_base_url')"
export FILMIX_LOGIN="$(bashio::config 'filmix_login')"
export FILMIX_PASSWORD="$(bashio::config 'filmix_password')"
export PUBLIC_BASE_URL="$(bashio::config 'public_base_url')"
export HTTP_PROXY_URL="$(bashio::config 'http_proxy')"
export API_KEY="$(bashio::config 'api_key')"
export LOG_LEVEL="$(bashio::config 'log_level')"

cd /app
exec node src/server.js
