function cookiePair(line) {
  const first = String(line || "").split(";")[0];
  const index = first.indexOf("=");
  if (index <= 0) return null;
  return [first.slice(0, index).trim(), first.slice(index + 1).trim()];
}

function responseCookies(headers) {
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const value = headers.get("set-cookie");
  return value ? [value] : [];
}

export class FilmixAuthClient {
  constructor({ baseUrl, login, password }) {
    const parsed = new URL(baseUrl);
    if (!/^https?:$/.test(parsed.protocol) || !/(^|\\.)filmix\\./i.test(parsed.hostname)) {
      throw new Error("Filmix base URL must use an official Filmix host");
    }
    this.baseUrl = parsed.origin;
    this.login = String(login || "").trim();
    this.password = String(password || "");
    this.cookies = new Map();
    this.authenticated = false;
    this.lastCheckedAt = null;
  }

  get cookieHeader() {
    return [...this.cookies.entries()]
      .filter(([, value]) => value && value.toLowerCase() !== "deleted")
      .map(([name, value]) => name + "=" + value)
      .join("; ");
  }

  updateCookies(headers) {
    for (const line of responseCookies(headers)) {
      const pair = cookiePair(line);
      if (pair) this.cookies.set(pair[0], pair[1]);
    }
  }

  hasAuthCookies() {
    const userId = String(this.cookies.get("dle_user_id") || "").toLowerCase();
    const password = String(this.cookies.get("dle_password") || "").toLowerCase();
    return Boolean(userId && password && userId !== "deleted" && password !== "deleted");
  }

  async request(url, options = {}) {
    const headers = new Headers(options.headers || {});
    headers.set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36");
    headers.set("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8");
    if (this.cookieHeader) headers.set("Cookie", this.cookieHeader);
    const response = await fetch(url, {
      ...options,
      headers,
      signal: AbortSignal.timeout(20000),
      redirect: "follow"
    });
    this.updateCookies(response.headers);
    return response;
  }

  async authenticate(force = false) {
    if (this.authenticated && !force) {
      return { authenticated: true, checkedAt: this.lastCheckedAt };
    }
    if (!this.login || !this.password) {
      throw new Error("Filmix login and password are not configured in add-on settings");
    }

    const home = await this.request(this.baseUrl + "/", {
      headers: { Accept: "text/html,application/xhtml+xml" }
    });
    if (!home.ok) throw new Error("Filmix website returned HTTP " + home.status);

    const body = new URLSearchParams({
      login_name: this.login,
      login_password: this.password,
      login: "submit",
      login_not_save: "yes"
    });
    const response = await this.request(this.baseUrl + "/engine/ajax/user_auth.php", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Referer": this.baseUrl + "/",
        "Origin": this.baseUrl,
        "X-Requested-With": "XMLHttpRequest",
        "Accept": "*/*"
      },
      body: body.toString()
    });
    const result = (await response.text()).trim();
    if (!response.ok) throw new Error("Filmix login failed with HTTP " + response.status);
    if (!this.hasAuthCookies()) {
      // Do not return the upstream response body: some sites echo sensitive
      // account or anti-bot details in their authentication response.
      throw new Error(result && !/<[^>]+>/.test(result)
        ? "Filmix did not issue an authenticated session. Check credentials or whether Filmix requires a browser challenge."
        : "Filmix authentication was not confirmed. Check credentials or whether Filmix requires a browser challenge.");
    }

    this.authenticated = true;
    this.lastCheckedAt = new Date().toISOString();
    return { authenticated: true, checkedAt: this.lastCheckedAt };
  }

  async status() {
    return {
      configured: Boolean(this.login && this.password),
      authenticated: this.authenticated && this.hasAuthCookies(),
      checkedAt: this.lastCheckedAt
    };
  }
}
