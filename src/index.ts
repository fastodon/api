import { latestRelease, publishedReleases } from "./releases.ts"
import { parseVersion, updateNotices, URGENT_MARKER, type Release } from "./update-check.ts"

interface Env {
  /** Optional: raises GitHub's limit from 60 to 5,000 requests an hour. */
  GITHUB_TOKEN?: string
}

const RELEASES = "https://api.github.com/repos/fastodon/fastodon/releases?per_page=100"
/** Bump `shape` when the cached list changes shape, so a new deploy never reads an older one's copy. */
const CACHE_KEY = `${RELEASES}&shape=2`
const FALLBACK_KEY = `${CACHE_KEY}&fallback`
/**
 * How long one answer from GitHub is reused, in each data center and in browsers. With
 * GITHUB_TOKEN, GitHub allows 5,000 calls an hour: once a minute, 83 busy data centers.
 */
const CACHE_SECONDS = 60
/** How long the last good answer is kept, to fall back on when GitHub fails. */
const FALLBACK_SECONDS = 86_400
/** fastodon.org asks for /releases/latest from visitors' browsers, so any site may read the releases. */
const CORS = { "Access-Control-Allow-Origin": "*" }

type Route = (url: URL, env: Env, ctx: ExecutionContext) => Promise<Response>

const ROUTES: Record<string, Route> = {
  "/update-check": updateCheck,
  "/releases": (_url, env, ctx) => list(env, ctx),
  "/releases/latest": (_url, env, ctx) => latest(env, ctx),
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    const route = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : undefined
    if (!route) return Response.json({ error: "Not found" }, { status: 404 })
    if (request.method !== "GET") {
      return Response.json({ error: "Method not allowed" }, { status: 405, headers: { Allow: "GET" } })
    }
    return route(url, env, ctx)
  },
} satisfies ExportedHandler<Env>

/** GET /update-check?version=5.0.0: the releases newer than a server's, in Mastodon's format. */
async function updateCheck(url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  // A raw "+" in a query string reads as a space: 5.0.0+metadata arrives as "5.0.0 metadata".
  const current = parseVersion((url.searchParams.get("version") ?? "").replaceAll(" ", "+"))
  if (!current) return Response.json({ error: "Pass the server's version, as in ?version=5.0.0" }, { status: 400 })

  const releases = await fetchReleases(env, ctx)
  if (!releases) return Response.json({ error: "Could not read the releases from GitHub" }, { status: 502 })

  return Response.json(
    { updatesAvailable: updateNotices(releases, current) },
    { headers: { "Cache-Control": `public, max-age=${CACHE_SECONDS}` } },
  )
}

/** GET /releases: every published release and its downloads, newest first. Empty before the first one. */
async function list(env: Env, ctx: ExecutionContext): Promise<Response> {
  const releases = await fetchReleases(env, ctx)
  if (!releases) return Response.json({ error: "Could not read the releases from GitHub" }, { status: 502, headers: CORS })

  const headers = { ...CORS, "Cache-Control": `public, max-age=${CACHE_SECONDS}` }
  return Response.json(publishedReleases(releases), { headers })
}

/** GET /releases/latest: the newest release and its downloads, or 404 before the first one. */
async function latest(env: Env, ctx: ExecutionContext): Promise<Response> {
  const releases = await fetchReleases(env, ctx)
  if (!releases) return Response.json({ error: "Could not read the releases from GitHub" }, { status: 502, headers: CORS })

  const headers = { ...CORS, "Cache-Control": `public, max-age=${CACHE_SECONDS}` }
  const release = latestRelease(releases)
  if (!release) return Response.json({ error: "No release yet" }, { status: 404, headers })
  return Response.json(release, { headers })
}

interface GitHubRelease {
  tag_name: string
  html_url: string
  body: string | null
  draft: boolean
  prerelease: boolean
  assets: { name: string; browser_download_url: string }[]
}

/**
 * fastodon/fastodon's releases, from this data center's cache or from GitHub. When GitHub
 * fails (usually its limit on calls without a token), the last good answer, up to a day old.
 * Null only when GitHub fails and this data center has never had a good answer.
 */
async function fetchReleases(env: Env, ctx: ExecutionContext): Promise<Release[] | null> {
  const cached = await readCache(CACHE_KEY)
  if (cached) return cached

  const releases = await fetchFromGitHub(env)
  if (releases) {
    ctx.waitUntil(Promise.all([writeCache(CACHE_KEY, releases, CACHE_SECONDS), writeCache(FALLBACK_KEY, releases, FALLBACK_SECONDS)]))
    return releases
  }

  const fallback = await readCache(FALLBACK_KEY)
  // Reuse it like a fresh answer, so every request doesn't ask GitHub again meanwhile.
  if (fallback) ctx.waitUntil(writeCache(CACHE_KEY, fallback, CACHE_SECONDS))
  return fallback
}

async function fetchFromGitHub(env: Env): Promise<Release[] | null> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "fastodon-api" }
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`
  try {
    const response = await fetch(RELEASES, { headers })
    if (!response.ok) return null
    return ((await response.json()) as GitHubRelease[]).map((release) => ({
      tag: release.tag_name,
      url: release.html_url,
      urgent: release.body?.includes(URGENT_MARKER) ?? false,
      // The release workflow creates the release, then uploads the archives: wait for them.
      published: !release.draft && !release.prerelease && release.assets.length > 0,
      assets: release.assets.map((asset) => ({ name: asset.name, url: asset.browser_download_url })),
    }))
  } catch {
    return null
  }
}

async function readCache(key: string): Promise<Release[] | null> {
  const cached = await caches.default.match(new Request(key))
  return cached ? cached.json() : null
}

function writeCache(key: string, releases: Release[], seconds: number) {
  return caches.default.put(new Request(key), Response.json(releases, { headers: { "Cache-Control": `max-age=${seconds}` } }))
}
