/**
 * The update check that Fastodon (like Mastodon) runs every 30 minutes:
 * GET /update-check?version=5.0.0 answers with the releases newer than that version.
 * The response shape is what Mastodon's SoftwareUpdateCheckService reads.
 */

/** The fields of a GitHub release that the API needs. */
export interface Release {
  tag: string
  url: string
  urgent: boolean
  published: boolean
  /** The archives and their .sha256 files, as GitHub serves them for download. */
  assets: { name: string; url: string }[]
}

export interface UpdateNotice {
  version: string
  urgent: boolean
  type: "major" | "minor" | "patch"
  releaseNotes: string
}

export interface Version {
  major: number
  minor: number
  patch: number
  /** Pre-release identifiers: ["rc", "1"] for 5.0.0-rc.1. */
  pre: string[]
}

/** Put this anywhere in a release's notes to mark it urgent. GitHub doesn't display it. */
export const URGENT_MARKER = "<!-- urgent -->"

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** Reads 5.0.0, v5.0.0, 5.1.0-rc.1 or 5.0.0+metadata. */
export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text.trim())
  if (!match) return null
  const [, major, minor, patch, pre] = match
  return { major: Number(major), minor: Number(minor), patch: Number(patch), pre: pre ? pre.split(".") : [] }
}

/** Semantic-version order: below zero when a is older than b. */
export function compareVersions(a: Version, b: Version): number {
  for (const part of ["major", "minor", "patch"] as const) {
    if (a[part] !== b[part]) return a[part] - b[part]
  }
  // A release is newer than its own pre-releases: 5.0.0 comes after 5.0.0-rc.1.
  if (a.pre.length === 0 || b.pre.length === 0) return b.pre.length - a.pre.length
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i]
    const y = b.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) return Number(x) - Number(y)
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

function releaseType({ minor, patch }: Version): UpdateNotice["type"] {
  if (patch > 0) return "patch"
  return minor > 0 ? "minor" : "major"
}

/** Every published release newer than `current`, newest first. */
export function updateNotices(releases: Release[], current: Version): UpdateNotice[] {
  return releases
    .flatMap((release) => {
      const version = parseVersion(release.tag)
      if (!release.published || !version || version.pre.length > 0) return []
      if (compareVersions(version, current) <= 0) return []
      return [{ version, release }]
    })
    .sort((a, b) => compareVersions(b.version, a.version))
    .map(({ version, release }) => ({
      version: `${version.major}.${version.minor}.${version.patch}`,
      urgent: release.urgent,
      type: releaseType(version),
      releaseNotes: release.url,
    }))
}
