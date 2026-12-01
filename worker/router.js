/**
 * Pure routing logic for the AJRRN Worker (no Cloudflare APIs, so it can be
 * unit-tested with plain Node).
 *
 * The build output has one directory per language: /en/, /fr/, /es/, /ar/,
 * plus shared /assets/.  This module decides, for an incoming request, whether
 * to redirect or which asset path to serve.
 *
 *  Production (custom domains):
 *    ajrrn.org/about/        -> asset /en/about/
 *    fr.ajrrn.org/about/     -> asset /fr/about/
 *    ajrrn.org/fr/about/     -> 301 https://fr.ajrrn.org/about/
 *    ajrrn.org/en/about/     -> 301 https://ajrrn.org/about/
 *    www.ajrrn.org/x         -> 301 https://ajrrn.org/x
 *
 *  Preview / local (any other hostname, e.g. *.workers.dev, localhost):
 *    host/                   -> 302 /en/
 *    host/fr/about/          -> asset /fr/about/
 *
 *  Any host:
 *    /assets/...             -> asset as-is
 */

export const DEFAULT_CONFIG = {
  domain: "ajrrn.org",
  defaultLanguage: "en",
  languages: ["en", "fr", "es", "ar"],
  // Paths that are language-independent and served from the root of the build.
  sharedPrefixes: ["/assets/"],
  // Old language-relative paths that moved: 301 to the new path on the same
  // language. Keys and values are exact paths with trailing slash.
  movedPaths: {
    "/events/": "/news/", // events list merged into the News & events page (2026-08)
    // Webinar content moved to the AJRRN Event Series page (2026-12); the
    // event file has `moved_to:` so it is no longer built.
    "/events/2026-11-24-mtm-webinar/": "/news/event-series/#webinar-01",
  },
};

/** Map hostname -> language code, or null if this is not a production hostname. */
export function languageForHost(hostname, config = DEFAULT_CONFIG) {
  const host = hostname.toLowerCase();
  if (host === config.domain) return config.defaultLanguage;
  for (const lang of config.languages) {
    if (host === `${lang}.${config.domain}`) return lang;
  }
  return null;
}

/** Append a query string to a path that may end in a #fragment. */
function withSearch(path, search) {
  if (!search) return path;
  const i = path.indexOf("#");
  return i < 0 ? path + search : path.slice(0, i) + search + path.slice(i);
}

/** New path for a language-relative path that has moved, or null. */
function movedTo(rest, config) {
  const moved = config.movedPaths || {};
  const key = rest.endsWith("/") ? rest : `${rest}/`;
  return Object.prototype.hasOwnProperty.call(moved, key) ? moved[key] : null;
}

function langPrefix(pathname, config) {
  const m = pathname.match(/^\/([a-z]{2})(\/|$)/);
  if (m && config.languages.includes(m[1])) {
    return { lang: m[1], rest: pathname.slice(m[1].length + 1) || "/" };
  }
  return null;
}

/**
 * Decide what to do with a request.
 * @param {URL} url
 * @param {object} config
 * @returns {{type:"redirect", status:number, location:string} | {type:"asset", path:string, lang:string|null}}
 */
export function resolve(url, config = DEFAULT_CONFIG) {
  const hostname = url.hostname.toLowerCase();
  let pathname = url.pathname;
  const search = url.search || "";

  // Collapse duplicate slashes.
  if (/\/\//.test(pathname)) pathname = pathname.replace(/\/{2,}/g, "/");

  // www -> apex.
  if (hostname === `www.${config.domain}`) {
    return { type: "redirect", status: 301, location: `https://${config.domain}${pathname}${search}` };
  }

  // Shared, language-independent files.
  if (config.sharedPrefixes.some((p) => pathname.startsWith(p))) {
    return { type: "asset", path: pathname, lang: null };
  }

  const hostLang = languageForHost(hostname, config);
  const prefixed = langPrefix(pathname, config);

  if (hostLang) {
    // Production: a language prefix in the path is redundant -> canonicalise
    // (and apply moved paths in the same hop).
    if (prefixed) {
      const targetHost = prefixed.lang === config.defaultLanguage ? config.domain : `${prefixed.lang}.${config.domain}`;
      const rest = movedTo(prefixed.rest, config) || prefixed.rest;
      return { type: "redirect", status: 301, location: `https://${targetHost}${withSearch(rest, search)}` };
    }
    const moved = movedTo(pathname, config);
    if (moved) return { type: "redirect", status: 301, location: `https://${hostname}${withSearch(moved, search)}` };
    return { type: "asset", path: `/${hostLang}${pathname}`, lang: hostLang };
  }

  // Preview / local: language lives in the path.
  if (prefixed) {
    const moved = movedTo(prefixed.rest, config);
    if (moved) return { type: "redirect", status: 301, location: `/${prefixed.lang}${withSearch(moved, search)}` };
    return { type: "asset", path: pathname, lang: prefixed.lang };
  }
  if (pathname === "/" || pathname === "") {
    return { type: "redirect", status: 302, location: `/${config.defaultLanguage}/${search}` };
  }
  // Unprefixed path on a preview host: try the default language.
  const moved = movedTo(pathname, config);
  if (moved) return { type: "redirect", status: 301, location: `/${config.defaultLanguage}${withSearch(moved, search)}` };
  return { type: "asset", path: `/${config.defaultLanguage}${pathname}`, lang: config.defaultLanguage };
}

/**
 * Rewrite a Location header produced by the asset server (which knows only the
 * /<lang>/... paths) into the public form for this request.
 */
export function publicLocation(location, requestUrl, config = DEFAULT_CONFIG) {
  if (!location) return location;
  let loc;
  try {
    loc = new URL(location, requestUrl);
  } catch {
    return location;
  }
  const hostLang = languageForHost(requestUrl.hostname, config);
  if (!hostLang) return loc.pathname + loc.search; // preview: paths already public
  const prefixed = langPrefix(loc.pathname, config);
  if (prefixed && prefixed.lang === hostLang) {
    return `https://${requestUrl.hostname}${prefixed.rest}${loc.search}`;
  }
  return loc.pathname + loc.search;
}
