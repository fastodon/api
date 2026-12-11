import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import worker from "./index.ts"

// Stand-ins for the Workers cache, which drops entries after their max-age on this clock, and for GitHub.
let now = 0
const cache = new Map<string, { response: Response; expires: number }>()
Object.assign(globalThis, {
  caches: {
    default: {
      match: async (request: Request) => {
        const entry = cache.get(request.url)
        return entry && entry.expires > now ? entry.response.clone() : undefined
      },
      put: async (request: Request, response: Response) => {
        const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("Cache-Control") ?? "")?.[1] ?? 0)
        cache.set(request.url, { response, expires: now + maxAge })
      },
    },
  },
})
const minutes = (n: number) => n * 60

let githubCalls = 0
let github: () => Response
globalThis.fetch = (async () => {
  githubCalls++
  return github()
}) as typeof fetch

const pending: Promise<unknown>[] = []
const ctx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } as unknown as ExecutionContext

async function get(path: string) {
  const request = new Request(`https://api.fastodon.org${path}`)
  const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], {}, ctx)
  await Promise.all(pending)
  return { status: response.status, headers: response.headers, body: await response.json() }
}

async function check(query: string) {
  const { status, body } = await get(`/update-check${query}`)
  return { status, body }
}

/** A release's Linux archive, as the API lists it. */
const archive = (tag: string) => ({
  name: `fastodon-${tag}-linux-x86_64.tar.gz`,
  url: `https://github.com/fastodon/fastodon/releases/download/${tag}/fastodon-${tag}-linux-x86_64.tar.gz`,
})

const release = (tag: string, extra: object = {}) => ({
  tag_name: tag,
  html_url: `https://github.com/fastodon/fastodon/releases/tag/${tag}`,
  body: "",
  draft: false,
  prerelease: false,
  assets: [{ name: archive(tag).name, browser_download_url: archive(tag).url }],
  ...extra,
})

beforeEach(() => {
  now = 0
  cache.clear()
  githubCalls = 0
  github = () =>
    Response.json([
      release("v5.0.2", { assets: [] }),
      release("v5.0.1", { body: "Security fixes.\n<!-- urgent -->" }),
      release("v5.1.0-rc.1", { prerelease: true }),
      release("v5.0.0"),
    ])
})

test("answers with the newer releases, in Mastodon's format", async () => {
  assert.deepEqual(await check("?version=5.0.0"), {
    status: 200,
    body: {
      updatesAvailable: [
        {
          version: "5.0.1",
          urgent: true,
          type: "patch",
          releaseNotes: "https://github.com/fastodon/fastodon/releases/tag/v5.0.1",
        },
      ],
    },
  })
})

test("asks GitHub once a minute, and answers from the cache meanwhile", async () => {
  await check("?version=5.0.0")
  await check("?version=4.3.0+glitch")
  now += 59
  const latest = await get("/releases/latest")
  assert.equal(latest.headers.get("Cache-Control"), "public, max-age=60")
  assert.equal(githubCalls, 1)

  now += 1
  await get("/releases/latest")
  assert.equal(githubCalls, 2)
})

test("/releases/latest answers with the newest published release and its downloads, to any site", async () => {
  const { status, headers, body } = await get("/releases/latest")
  assert.equal(status, 200)
  assert.equal(headers.get("Access-Control-Allow-Origin"), "*")
  assert.deepEqual(body, {
    version: "5.0.1",
    tag: "v5.0.1",
    url: "https://github.com/fastodon/fastodon/releases/tag/v5.0.1",
    assets: [archive("v5.0.1")],
  })
})

test("/releases lists every published release and its downloads, newest first, to any site", async () => {
  const { status, headers, body } = await get("/releases")
  assert.equal(status, 200)
  assert.equal(headers.get("Access-Control-Allow-Origin"), "*")
  assert.equal(headers.get("Cache-Control"), "public, max-age=60")
  assert.deepEqual(body, [
    {
      version: "5.0.1",
      tag: "v5.0.1",
      url: "https://github.com/fastodon/fastodon/releases/tag/v5.0.1",
      assets: [archive("v5.0.1")],
    },
    {
      version: "5.0.0",
      tag: "v5.0.0",
      url: "https://github.com/fastodon/fastodon/releases/tag/v5.0.0",
      assets: [archive("v5.0.0")],
    },
  ])
})

test("/releases is empty before the first release, and answers 502 when GitHub is down", async () => {
  github = () => Response.json([release("v5.0.0-rc.1", { prerelease: true })])
  const none = await get("/releases")
  assert.equal(none.status, 200)
  assert.deepEqual(none.body, [])

  cache.clear()
  github = () => new Response("rate limited", { status: 403 })
  const down = await get("/releases")
  assert.equal(down.status, 502)
  assert.equal(down.headers.get("Access-Control-Allow-Origin"), "*")
})

test("/releases/latest answers 404 before the first release, and 502 when GitHub is down", async () => {
  github = () => Response.json([release("v5.0.0-rc.1", { prerelease: true })])
  const none = await get("/releases/latest")
  assert.equal(none.status, 404)
  assert.equal(none.headers.get("Access-Control-Allow-Origin"), "*")

  cache.clear()
  github = () => new Response("rate limited", { status: 403 })
  const down = await get("/releases/latest")
  assert.equal(down.status, 502)
  assert.equal(down.headers.get("Access-Control-Allow-Origin"), "*")
})

test("when GitHub fails, answers with the last good copy and waits a minute before asking again", async () => {
  await get("/releases/latest")
  now += minutes(2)
  github = () => new Response("rate limited", { status: 403 })

  const stale = await get("/releases/latest")
  assert.equal(stale.status, 200)
  assert.equal((stale.body as { version: string }).version, "5.0.1")
  assert.equal((await check("?version=5.0.0")).status, 200)
  assert.equal(githubCalls, 2)

  now += minutes(2)
  await get("/releases/latest")
  assert.equal(githubCalls, 3)
})

test("the last good copy lasts a day", async () => {
  await get("/releases/latest")
  now += minutes(24 * 60 + 1)
  github = () => new Response("rate limited", { status: 403 })
  assert.equal((await get("/releases/latest")).status, 502)
})

test("a failed request to GitHub counts as GitHub being down", async () => {
  github = () => {
    throw new TypeError("fetch failed")
  }
  assert.equal((await get("/releases/latest")).status, 502)
})

test("rejects a missing version, and reports GitHub being down", async () => {
  assert.equal((await check("")).status, 400)
  github = () => new Response("rate limited", { status: 403 })
  assert.equal((await check("?version=5.0.0")).status, 502)
})
