import { compareVersions, parseVersion, type Release, type Version } from "./update-check.ts"

/** What GET /releases/latest answers: the release fastodon.org offers for download. */
export interface Latest {
  /** 5.0.1, without the "v". */
  version: string
  tag: string
  /** The release's page on GitHub. */
  url: string
  assets: Release["assets"]
}

/** The newest published release by version number, skipping pre-releases. */
export function latestRelease(releases: Release[]): Latest | null {
  let newest: { release: Release; version: Version } | null = null
  for (const release of releases) {
    const version = parseVersion(release.tag)
    if (!release.published || !version || version.pre.length > 0) continue
    if (!newest || compareVersions(version, newest.version) > 0) newest = { release, version }
  }
  if (!newest) return null
  const { release, version } = newest
  return {
    version: `${version.major}.${version.minor}.${version.patch}`,
    tag: release.tag,
    url: release.url,
    assets: release.assets,
  }
}
