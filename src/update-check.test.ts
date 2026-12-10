import assert from "node:assert/strict"
import { test } from "node:test"
import { compareVersions, parseVersion, updateNotices, type Release } from "./update-check.ts"

const release = (tag: string, extra: Partial<Release> = {}): Release => ({
  tag,
  url: `https://github.com/fastodon/fastodon/releases/tag/${tag}`,
  urgent: false,
  published: true,
  assets: [],
  ...extra,
})

const version = (text: string) => {
  const parsed = parseVersion(text)
  assert.ok(parsed, text)
  return parsed
}

test("lists the published releases newer than the server's, newest first", () => {
  const releases = [
    release("v5.0.0"),
    release("v5.0.1", { urgent: true }),
    release("v5.1.0"),
    release("v5.1.1", { published: false }),
    release("v5.2.0-rc.1"),
    release("v6.0.0"),
  ]
  assert.deepEqual(updateNotices(releases, version("5.0.0")), [
    { version: "6.0.0", urgent: false, type: "major", releaseNotes: releases[5].url },
    { version: "5.1.0", urgent: false, type: "minor", releaseNotes: releases[2].url },
    { version: "5.0.1", urgent: true, type: "patch", releaseNotes: releases[1].url },
  ])
})

test("a server up to date gets an empty list", () => {
  assert.deepEqual(updateNotices([release("v5.0.0")], version("5.0.0")), [])
})

test("a server on a pre-release is offered the release itself", () => {
  const notices = updateNotices([release("v5.0.1"), release("v5.1.0")], version("5.1.0-beta.1"))
  assert.deepEqual(
    notices.map((notice) => notice.version),
    ["5.1.0"],
  )
})

test("reads versions with or without v, pre-release and build metadata", () => {
  assert.deepEqual(parseVersion("v5.0.0"), { major: 5, minor: 0, patch: 0, pre: [] })
  assert.deepEqual(parseVersion("5.1.0-rc.1+fastodon"), { major: 5, minor: 1, patch: 0, pre: ["rc", "1"] })
  assert.equal(parseVersion("5.0"), null)
  assert.equal(parseVersion("latest"), null)
})

test("orders pre-releases the way semantic versioning does", () => {
  const ordered = ["5.0.0-beta.2", "5.0.0-beta.10", "5.0.0-rc.1", "5.0.0", "5.0.1"]
  for (let i = 1; i < ordered.length; i++) {
    assert.ok(compareVersions(version(ordered[i - 1]), version(ordered[i])) < 0, `${ordered[i - 1]} < ${ordered[i]}`)
  }
})
