import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import worker from "./index.ts"

// Stand-ins for the Workers cache and for GitHub.
const cache = new Map<string, Response>()
Object.assign(globalThis, {
  caches: {
    default: {
      match: async (request: Request) => cache.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => void cache.set(request.url, response),
    },
  },
})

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

test("asks GitHub once, then answers from the cache", async () => {
  await check("?version=5.0.0")
  await check("?version=4.3.0+glitch")
  await get("/releases/latest")
  assert.equal(githubCalls, 1)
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

test("rejects a missing version, and reports GitHub being down", async () => {
  assert.equal((await check("")).status, 400)
  github = () => new Response("rate limited", { status: 403 })
  assert.equal((await check("?version=5.0.0")).status, 502)
})
