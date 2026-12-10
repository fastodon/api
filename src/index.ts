import { parseVersion, updateNotices, URGENT_MARKER, type Release } from "./update-check.ts"

interface Env {
  /** Optional: raises GitHub's limit from 60 to 5,000 requests an hour. */
  GITHUB_TOKEN?: string
}

const RELEASES = "https://api.github.com/repos/fastodon/fastodon/releases?per_page=100"
/** How long one answer from GitHub is reused. Every Fastodon server checks every 30 minutes. */
const CACHE_SECONDS = 600

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname !== "/update-check") return Response.json({ error: "Not found" }, { status: 404 })
    if (request.method !== "GET") {
      return Response.json({ error: "Method not allowed" }, { status: 405, headers: { Allow: "GET" } })
    }

    // A raw "+" in a query string reads as a space: 5.0.0+metadata arrives as "5.0.0 metadata".
    const current = parseVersion((url.searchParams.get("version") ?? "").replaceAll(" ", "+"))
    if (!current) return Response.json({ error: "Pass the server's version, as in ?version=5.0.0" }, { status: 400 })

    const releases = await fetchReleases(env, ctx)
    if (!releases) return Response.json({ error: "Could not read the releases from GitHub" }, { status: 502 })

    return Response.json(
      { updatesAvailable: updateNotices(releases, current) },
      { headers: { "Cache-Control": `public, max-age=${CACHE_SECONDS}` } },
    )
  },
} satisfies ExportedHandler<Env>

interface GitHubRelease {
  tag_name: string
  html_url: string
  body: string | null
  draft: boolean
  prerelease: boolean
  assets: unknown[]
}

/** fastodon/fastodon's releases, from GitHub or from this data center's cache. */
async function fetchReleases(env: Env, ctx: ExecutionContext): Promise<Release[] | null> {
  const key = new Request(RELEASES)
  const cached = await caches.default.match(key)
  if (cached) return cached.json()

  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "fastodon-api" }
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`
  const response = await fetch(RELEASES, { headers })
  if (!response.ok) return null

  const releases = ((await response.json()) as GitHubRelease[]).map((release) => ({
    tag: release.tag_name,
    url: release.html_url,
    urgent: release.body?.includes(URGENT_MARKER) ?? false,
    // The release workflow creates the release, then uploads the archives: wait for them.
    published: !release.draft && !release.prerelease && release.assets.length > 0,
  }))
  const copy = Response.json(releases, { headers: { "Cache-Control": `max-age=${CACHE_SECONDS}` } })
  ctx.waitUntil(caches.default.put(key, copy))
  return releases
}
