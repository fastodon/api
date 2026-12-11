import assert from "node:assert/strict"
import { test } from "node:test"
import { latestRelease, publishedReleases } from "./releases.ts"
import type { Release } from "./update-check.ts"

const release = (tag: string, extra: Partial<Release> = {}): Release => ({
  tag,
  url: `https://github.com/fastodon/fastodon/releases/tag/${tag}`,
  urgent: false,
  published: true,
  assets: [],
  ...extra,
})

test("picks the highest version, not the first listed", () => {
  const latest = latestRelease([release("v5.0.3"), release("v5.1.0"), release("v5.0.10")])
  assert.equal(latest?.version, "5.1.0")
  assert.equal(latest?.tag, "v5.1.0")
})

test("skips pre-releases and releases still waiting for their archives", () => {
  const latest = latestRelease([release("v5.2.0-rc.1"), release("v5.1.1", { published: false }), release("v5.1.0")])
  assert.equal(latest?.version, "5.1.0")
})

test("is null before the first release", () => {
  assert.equal(latestRelease([]), null)
  assert.equal(latestRelease([release("v5.0.0-beta.1")]), null)
})

test("lists the published releases newest first, skipping pre-releases and those waiting for archives", () => {
  const tags = publishedReleases([
    release("v5.0.3"),
    release("v5.2.0-rc.1"),
    release("v5.1.0"),
    release("v5.1.1", { published: false }),
    release("v5.0.10"),
  ]).map((r) => r.tag)
  assert.deepEqual(tags, ["v5.1.0", "v5.0.10", "v5.0.3"])
  assert.deepEqual(publishedReleases([]), [])
})
