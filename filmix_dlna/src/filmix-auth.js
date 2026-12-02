import iconv from "iconv-lite";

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
  constructor({ baseUrl, login, password, fetchImpl = fetch }) {
    const parsed = new URL(baseUrl);
    if (!/^https?:$/.test(parsed.protocol) || !/(^|\.)filmix\./i.test(parsed.hostname)) {
      throw new Error("Filmix base URL must use an official Filmix host");
    }
    this.baseUrl = parsed.origin;
    this.login = String(login || "").trim();
    this.password = String(password || "");
    this.fetchImpl = fetchImpl;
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
    const response = await this.fetchImpl(url, {
      ...options,
      headers,
      signal: AbortSignal.timeout(20000),
      redirect: "follow"
    });
    this.updateCookies(response.headers);
    return response;
  }


  async getPlayerDataForUrl(pageUrl) {
    if (!String(pageUrl || "").trim()) throw new Error("Filmix movie or series page URL is missing");
    const page = new URL(String(pageUrl).trim());
    const moviePath = page.pathname.match(/(?:^|\/)(\d+)-[^/]+\.html\/?$/i);
    if (!/^https?:$/.test(page.protocol) || !/(^|\.)filmix\./i.test(page.hostname) || !moviePath) {
      throw new Error("A valid Filmix movie or series page URL is required");
    }
    // Filmix search links may include a trailing slash; canonicalize the page URL
    // before using it as the player-data referer.
    page.pathname = page.pathname.replace(/\/$/, "");
    await this.ensureAuthenticated();
    const postId = moviePath[1];
    // Warm up the canonical post page: Filmix stores opaque server-side state
    // and may reject player-data with 403 until the page has been visited.
    const warmUp = await this.request(page.toString(), {
      headers: { Accept: "text/html,application/xhtml+xml" }
    });
    if (!warmUp.ok) {
      throw new Error("Filmix post page warm-up returned HTTP " + warmUp.status);
    }
    const referer = warmUp.url || page.toString();
    const body = new URLSearchParams({ post_id: postId, showfull: "true" });
    const response = await this.request(this.baseUrl + "/api/movies/player-data?t=" + Date.now(), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Referer": referer,
        "Origin": this.baseUrl,
        "X-Requested-With": "XMLHttpRequest",
        "Accept": "application/json, text/javascript, */*; q=0.01"
      },
      body: body.toString()
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.ok) throw new Error("Filmix player-data returned HTTP " + response.status);
    const text = iconv.decode(bytes, "win1251");
    let data;
    try { data = JSON.parse(text); } catch {
      this.authenticated = false;
      throw new Error("Filmix returned an unreadable player-data response");
    }
    if (!data?.message) throw new Error("Filmix player-data response has no movie information");
    return data;
  }

  async fetchManifest(manifestUrl) {
    const url = new URL(String(manifestUrl || ""));
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)filmix\./i.test(url.hostname)) {
      throw new Error("Filmix manifest URL must use an official Filmix host");
    }
    const response = await this.request(url.toString(), {
      headers: {
        Accept: "text/plain,application/json,*/*",
        Referer: this.baseUrl + "/"
      }
    });
    if (!response.ok) throw new Error("Filmix manifest returned HTTP " + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 8 * 1024 * 1024) throw new Error("Filmix manifest is too large");
    return iconv.decode(bytes, "win1251");
  }

  async search(query) {
    const term = String(query || "").trim();
    if (term.length < 2) throw new Error("Search query must contain at least 2 characters");
    await this.ensureAuthenticated();
    const url = new URL(this.baseUrl + "/index.php");
    url.searchParams.set("do", "search");
    url.searchParams.set("subaction", "search");
    url.searchParams.set("story", term);
    const response = await this.request(url.toString(), {
      headers: { Accept: "text/html,application/xhtml+xml" }
    });
    if (!response.ok) throw new Error("Filmix search returned HTTP " + response.status);
    const html = iconv.decode(Buffer.from(await response.arrayBuffer()), "win1251");
    const results = [];
    const seen = new Set();
    const anchors = html.matchAll(/<a\b([^>]*?)href\s*=\s*["']([^"']+)["']([^>]*)>([\s\S]*?)<\/a>/gi);
    for (const match of anchors) {
      let page;
      try { page = new URL(match[2].replace(/&amp;/g, "&"), this.baseUrl); } catch { continue; }
      if (!/^https?:$/.test(page.protocol) || !/(^|\.)filmix\./i.test(page.hostname) || !/\/\d+-[^/]+\.html\/?$/i.test(page.pathname)) continue;
      page.search = "";
      page.hash = "";
      const canonical = page.toString();
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      const attrs = match[1] + " " + match[3];
      const titleAttr = attrs.match(/\btitle\s*=\s*["']([^"']+)["']/i)?.[1];
      const title = String(titleAttr || match[4].replace(/<[^>]*>/g, " "))
        .replace(/&nbsp;/gi, " ").replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"').replace(/&#0*39;/g, "'")
        .replace(/\s+/g, " ").trim();
      if (!title) continue;
      results.push({ title: title.slice(0, 240), url: canonical });
      if (results.length >= 30) break;
    }
    return results;
  }

  async ensureAuthenticated() {
    if (this.authenticated && this.hasAuthCookies()) return;
    if (!this.login || !this.password) {
      throw new Error("Filmix login and password are not configured in add-on settings");
    }
    await this.authenticate(false);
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
