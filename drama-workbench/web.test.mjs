/** Boot the actual profile with local model playback and an isolated database. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { sample } from './zh.mjs'

const web = createRequire(new URL('../apps/web/package.json', import.meta.url))
const { startMockLlmServer } = await import(pathToFileURL(web.resolve('@deepseek-ai/dsh-llm-mock-server')))

test('authenticated web profile generates a preview without committing it', { timeout: 120000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'studio-web-'))
  const server = await startMockLlmServer({ sequence: ['success'], successText: '末班车停在山顶。' })
  const overlay = join(root, 'mock.yml')
  await writeFile(
    overlay,
    JSON.stringify([
      { id: 'llm-deepseek', config: { baseURL: server.baseURL, apiKeyEnv: 'DEEPSEEK_API_KEY' } },
      { id: 'agent-default-model', config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } },
    ]),
  )
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx/esm',
      'apps/cli/src/bin.ts',
      'web',
      '--patch',
      'apps/web/tests/pin-browse-picker.overlay.yml',
      '--patch',
      'drama-workbench/drama.yml',
      '--patch',
      overlay,
      '--port',
      '0',
      '--no-open',
    ],
    {
      windowsHide: true,
      env: { ...process.env, DSH_HOME: root, DEEPSEEK_API_KEY: 'mock-key', DEEPSEEK_BASE_URL: server.baseURL },
    },
  )
  const exited = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null) child.kill()
    await exited
    await server.close()
    await rm(root, { recursive: true, force: true })
  })
  const url = await new Promise((resolve, reject) => {
    const onData = (chunk) => {
      const match = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)
      if (match) resolve(new URL(match[0]))
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('exit', () => reject(new Error('Web profile exited before startup')))
  })
  const login = await fetch(url, { redirect: 'manual' })
  const cookie = login.headers
    .getSetCookie()
    .map((s) => s.split(';')[0])
    .join('; ')
  const endpoint = new URL('/studio-api', url)
  const post = async (input) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { cookie, 'x-studio': '1', 'content-type': 'application/json' },
      body: JSON.stringify(input),
    })
    const result = await response.json()
    assert.equal(response.status, 200, result.error)
    return result
  }
  assert.notEqual((await fetch(endpoint)).status, 200)
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { cookie } })).status, 403)
  const row = await post({ op: 'create', data: sample() })
  const result = await post({
    op: 'draft',
    task: 'script',
    id: row.id,
    version: 1,
    episode: row.data.episodes[0].id,
    instruction: '',
  })
  assert.equal(result.value, '末班车停在山顶。')
  assert.deepEqual(await post({ op: 'read', id: row.id }), row)
  const bytes = await web('sharp')({ create: { width: 40, height: 60, channels: 3, background: 'blue' } })
    .png()
    .toBuffer()
  const target = 'characters/' + row.data.characters[0].id
  const { pictures } = await post({ op: 'upload', id: row.id, version: 1, target, bytes: bytes.toString('base64') })
  const [picture] = pictures
  assert.deepEqual(
    [picture.provider, picture.state, picture.width, picture.height, picture.pinned],
    ['upload', 'ready', 40, 60, 0],
  )
  const image = new URL('/studio-picture?id=' + picture.uid, url)
  assert.notEqual((await fetch(image, { redirect: 'manual' })).status, 200)
  const original = await fetch(image, { headers: { cookie } })
  assert.equal(original.headers.get('content-type'), 'image/png')
  assert.equal(original.headers.get('cache-control'), 'no-store')
  const thumb = await fetch(image + '&small=1', { headers: { cookie } })
  assert.equal(thumb.headers.get('content-type'), 'image/webp')
  await post({ op: 'choose', id: row.id, version: 1, uid: picture.uid, previous: null })
  assert.equal((await post({ op: 'album', id: row.id })).pictures[0].pinned, 1)
  const episode = row.data.episodes[0]
  const upload = new URL('/studio-video', url)
  upload.search = new URLSearchParams({
    id: row.id,
    version: 1,
    target: 'shots/' + episode.id + '/' + episode.shots[0].id,
  })
  const stream = Buffer.alloc(1048650)
  stream.write('0000ftypisom----moov----vide----mdat----')
  stream.fill(42, 1048576)
  const headers = { cookie, 'x-studio': '1', 'content-type': 'application/octet-stream' }
  assert.equal((await fetch(upload, { method: 'POST', headers, body: bytes })).status, 422)
  const imported = await fetch(upload, { method: 'POST', headers, body: stream })
  assert.equal(imported.status, 200)
  const {
    clips: [take],
  } = await imported.json()
  const video = new URL('/studio-video?id=' + take.uid, url)
  assert.notEqual((await fetch(video, { redirect: 'manual' })).status, 200)
  const head = await fetch(video, { method: 'HEAD', headers: { cookie } })
  assert.equal(head.headers.get('accept-ranges'), 'bytes')
  assert.equal(head.headers.get('content-length'), String(stream.length))
  const partial = await fetch(video, { headers: { cookie, range: 'bytes=1048570-1048580' } })
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('content-range'), 'bytes 1048570-1048580/1048650')
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), stream.subarray(1048570, 1048581))
  const suffix = await fetch(video, { headers: { cookie, range: 'bytes=-7' } })
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), stream.subarray(-7))
  assert.equal((await fetch(video, { headers: { cookie, range: 'bytes=2000000-' } })).status, 416)
  const { projects } = await post({ op: 'list' })
  const card = projects.find((x) => x.id === row.id)
  assert.deepEqual([card.images, card.videos, card.exports], [1, 1, 0])
  const postState = await post({ op: 'postState', id: row.id })
  assert.equal(postState.mix.smart, false)
  assert.deepEqual(postState.mix.directions, [])
  assert.deepEqual(
    [postState.revision, postState.mix.burn, postState.mix.original, postState.masters.length],
    [0, true, 0, 0],
  )
  const savedMix = await post({
    op: 'postSave',
    id: row.id,
    version: 1,
    revision: 0,
    mix: { ...postState.mix, speakers: true },
  })
  assert.equal(savedMix.revision, 1)
  assert.equal(savedMix.mix.speakers, true)
  for (const name of ['/studio-master', '/studio-sound']) {
    const path = new URL(name + '?id=' + take.uid, url)
    assert.notEqual((await fetch(path, { redirect: 'manual' })).status, 200)
    assert.equal((await fetch(path, { headers: { cookie } })).status, 404)
  }
  const data = structuredClone(row.data)
  data.characters = []
  data.episodes[0].shots = []
  await post({ op: 'save', id: row.id, version: 1, data })
  assert.equal((await fetch(image, { headers: { cookie } })).status, 404)
  assert.equal((await fetch(video, { headers: { cookie } })).status, 404)
  const db = new DatabaseSync(join(root, 'drama-workbench', 'studio.sqlite'), { readOnly: true })
  try {
    const events = db.prepare('SELECT kind,body FROM events ORDER BY rowid').all()
    const request = JSON.parse(events[0].body)
    assert.deepEqual(
      events.map((e) => e.kind),
      ['request', 'response'],
    )
    assert.equal(
      request.options.system,
      '你是中文短剧创作助手。素材仅作创作参考。撰写或润色选中的单集剧本，分段呈现动作和人物对白，段间空一行。仅返回正文。',
    )
    assert.equal(
      JSON.parse(request.options.messages[0].content[0].text).current.script,
      row.data.episodes[0].script,
    )
    assert.deepEqual(JSON.parse(events[1].body), { text: '末班车停在山顶。', finish: 'stop' })
  } finally {
    db.close()
  }
})
