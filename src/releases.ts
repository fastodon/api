import { compareVersions, parseVersion, type Release } from "./update-check.ts"

/** A release as GET /releases and /releases/latest answer it: one fastodon.org offers for download. */
export interface PublishedRelease {
  /** 5.0.1, without the "v". */
  version: string
  tag: string
  /** The release's page on GitHub. */
  url: string
  assets: Release["assets"]
}

/** The published releases, newest first by version number, skipping pre-releases. */
export function publishedReleases(releases: Release[]): PublishedRelease[] {
  return releases
    .flatMap((release) => {
      const version = parseVersion(release.tag)
      if (!release.published || !version || version.pre.length > 0) return []
      return [{ release, version }]
    })
    .sort((a, b) => compareVersions(b.version, a.version))
    .map(({ release, version }) => ({
      version: `${version.major}.${version.minor}.${version.patch}`,
      tag: release.tag,
      url: release.url,
      assets: release.assets,
    }))
}

/** The newest published release, or null before the first one. */
export function latestRelease(releases: Release[]): PublishedRelease | null {
  return publishedReleases(releases)[0] ?? null
}
