/** Keyless HTTP fixtures exercise provider requests, references and durable jobs. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { repository } from './store.mjs'
import { gallery } from './gallery.mjs'
import { sample } from './zh.mjs'

const sharp = createRequire(new URL('../apps/web/package.json', import.meta.url))('sharp')
const png = (color) =>
  sharp({ create: { width: 32, height: 48, channels: 3, background: color } })
    .png()
    .toBuffer()

async function setup(t, handle, resolveMini) {
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const data = Buffer.concat(chunks)
    const result = await handle(req, data, res)
    if (!res.destroyed) res.end(Buffer.isBuffer(result) ? result : JSON.stringify(result))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const db = new DatabaseSync(':memory:')
  const store = repository(db, 'local')
  const life = new AbortController()
  const base = 'http://127.0.0.1:' + server.address().port
  const media = gallery(db, 'local', store, life.signal, base, resolveMini)
  t.after(async () => {
    life.abort()
    await media.drain()
    server.closeAllConnections()
    server.close()
    db.close()
  })
  const { id, version, data } = store.execute({ op: 'create', data: sample() })
  const call = (body) => media.execute({ id, version, ...body })
  const album = async () => (await media.execute({ op: 'album', id })).pictures
  const paint = (
    items,
    provider = { kind: 'cloud', base, model: 'demo', key: 'test-only', size: 'project' },
    mode = 'available',
  ) => call({ op: 'paint', items, provider, mode, extra: '逆光' })
  const pin = async (target, bytes) => {
    const result = await call({ op: 'upload', target, bytes: bytes.toString('base64') })
    const uid = result.pictures[0].uid
    const selected = await call({ op: 'choose', uid, previous: null })
    assert.ok(selected.pictures[0].pinned)
    return uid
  }
  const first = data.episodes[0]
  const shots = first.shots.map((s) => 'shots/' + first.id + '/' + s.id)
  const person = 'characters/' + data.characters[0].id
  const location = 'scenes/' + data.scenes[0].id
  return { base, db, store, media, id, call, album, paint, pin, shots, person, location }
}

const mp4 = Buffer.from('0000ftypisom----moov----vide----mdat----')
const frame = () =>
  sharp({ create: { width: 360, height: 640, channels: 3, background: 'blue' } })
    .png()
    .toBuffer()
const film = (
  s,
  items,
  provider = { kind: 'seedance', base: s.base, model: 'ep-video', key: 'test-token', resolution: '720p' },
) => s.call({ op: 'film', items, provider, extra: '跟随' })

test('MiniMax images use the host key, project dimensions and ordered multipart references', async (t) => {
  let secret
  const s = await setup(
    t,
    () => {},
    async () => secret,
  )
  const provider = { kind: 'minimax', model: 'MiniMax-H3-Image' }
  const items = [{ target: s.person, refs: [] }]
  assert.equal((await s.paint(items, provider)).error, 'miniKey')
  secret = 'fake-service-key'
  assert.equal((await s.paint(items, { ...provider, base: s.base })).error, 'imageConfig')
  const calls = []
  const result = await frame()
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init })
    if (calls.length === 3) return Response.json({ error: { message: 'plan (2068)' } }, { status: 400 })
    return Response.json({ data: [{ b64_json: result.toString('base64') }] })
  })
  await s.paint(items, provider)
  await s.media.drain()
  const { pictures, settings } = await s.media.execute({ op: 'album', id: s.id })
  assert.equal(settings.miniKeyed, true)
  assert.equal(JSON.stringify({ settings, pictures }).includes(secret), false)
  assert.equal(pictures[0].state, 'ready')
  await s.call({ op: 'choose', uid: pictures[0].uid, previous: null })
  await s.paint([{ target: s.shots[0], refs: [pictures[0].uid] }], provider)
  await s.media.drain()
  assert.equal((await s.album())[0].state, 'ready')
  assert.deepEqual(
    calls.map((c) => c.url),
    ['https://api.minimax.cn/v1/images/generations', 'https://api.minimax.cn/v1/images/edits'],
  )
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.size, '1440x2560')
  assert.equal(body.response_format, 'b64_json')
  assert.equal(calls[1].init.body.getAll('image[]').length, 1)
  for (const { init } of calls) assert.equal(init.headers.authorization, 'Bearer ' + secret)
  await s.paint([{ target: s.location, refs: [] }], provider)
  await s.media.drain()
  assert.equal((await s.album())[0].error, 'miniAccess')
})

test('MiniMax resumes by task id with the new host credential and downloads without authorization', async (t) => {
  let secret = 'stub-one'
  const s = await setup(
    t,
    () => {},
    async () => secret,
  )
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init })
    if (init.method === 'POST') return Response.json({ task_id: '12345' })
    if (calls.length === 2) return new Response(null, { status: 403 })
    if (calls.length === 3)
      return Response.json({ status: 'succeeded', content: { url: 'https://cdn.example/demo.mp4' } })
    return new Response(mp4)
  })
  const target = s.shots[0]
  const items = [{ target, source: await s.pin(target, await frame()), seconds: 5 }]
  const provider = { kind: 'minimax', model: 'MiniMax-H3', resolution: '768P' }
  assert.equal((await film(s, items, { ...provider, key: 'browser-key' })).error, 'clipConfig')
  const { clips } = await film(s, items, provider)
  await s.media.drain()
  const album = () => s.media.execute({ op: 'album', id: s.id })
  assert.equal((await album()).clips[0].error, 'miniAccess')
  secret = 'stub-two'
  await s.call({ op: 'resumeClip', uid: clips[0].uid, key: 'unrelated-ark-key' })
  await s.media.drain()
  assert.equal((await album()).clips[0].state, 'ready')
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      'https://api.minimax.cn/v2/video_generation',
      'https://api.minimax.cn/v2/query/video_generation/12345',
      'https://api.minimax.cn/v2/query/video_generation/12345',
      'https://cdn.example/demo.mp4',
    ],
  )
  assert.deepEqual(
    calls.map((c) => c.init.headers?.authorization),
    ['Bearer stub-one', 'Bearer stub-one', 'Bearer stub-two', undefined],
  )
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.content[1].role, 'first_frame')
  assert.equal(body.response_format, 'flat')
  assert.equal(body.model, 'MiniMax-H3')
})

test('Seedance uses exactly the selected PNG per shot and downloads the movie without credentials', async (t) => {
  const requests = []
  const s = await setup(t, (req, body) => {
    requests.push({ path: req.url, auth: req.headers.authorization, body: body.length ? JSON.parse(body) : null })
    if (req.method === 'POST') return { id: 'cgt-' + requests.length }
    if (req.url === '/film') return mp4
    return { status: 'succeeded', content: { video_url: s.base + '/film' } }
  })
  const items = []
  for (const target of s.shots.slice(0, 2))
    items.push({ target, source: await s.pin(target, await frame()), seconds: 5 })
  assert.equal((await film(s, [items[0], { ...items[1], source: items[0].source }])).error, 'clipFrame')
  assert.equal((await film(s, [items[0], items[0]])).error, 'clipBusy')
  assert.equal((await film(s, [{ ...items[0], seconds: 3 }])).error, 'clipConfig')
  assert.equal(
    (
      await film(s, items, {
        kind: 'seedance',
        base: 'http://localhost:9999',
        model: 'ep-test',
        key: 'fake',
        resolution: '720p',
      })
    ).error,
    'clipConfig',
  )
  assert.equal(requests.length, 0)
  assert.equal((await film(s, items)).clips.length, 2)
  assert.equal((await film(s, items)).error, 'clipBusy')
  await s.media.drain()
  assert.equal(requests.length, 6)
  for (const [i, item] of items.entries()) {
    const [post, poll, get] = requests.slice(i * 3, i * 3 + 3)
    assert.equal(post.path, '/contents/generations/tasks')
    assert.equal(poll.path, post.path + '/cgt-' + (i * 3 + 1))
    assert.equal(post.auth, 'Bearer test-token')
    assert.equal(get.auth, undefined)
    const body = post.body
    assert.deepEqual(
      [body.model, body.duration, body.resolution, body.ratio, body.generate_audio],
      ['ep-video', 5, '720p', '9:16', false],
    )
    assert.match(body.content[0].text, /跟随/)
    assert.deepEqual(body.content[1], {
      type: 'image_url',
      role: 'first_frame',
      image_url: { url: 'data:image/png;base64,' + Buffer.from(s.media.image(item.source)).toString('base64') },
    })
  }
  const { clips } = await s.media.execute({ op: 'album', id: s.id })
  assert.ok(clips.every((c) => c.state === 'ready' && c.mime === 'video/mp4'))
  assert.ok(!JSON.stringify(clips).includes('test-token'))
  const uid = clips[0].uid
  assert.equal((await s.call({ op: 'pickClip', uid, previous: null })).clips[0].pinned, 1)
  assert.equal((await s.call({ op: 'pickClip', uid, previous: null })).error, 'conflict')
  assert.equal((await s.call({ op: 'deleteClip', uid })).error, 'clipUsed')
  await s.call({ op: 'pickClip', uid, previous: uid })
  assert.equal((await s.call({ op: 'deleteClip', uid })).clips.length, 1)
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM clip_parts').get().n, 1)
  s.store.execute({ op: 'delete', id: s.id, version: 1 })
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM clip_parts').get().n, 0)
})

test('ComfyUI resumes a failed download by id without re-upload or a second submission', async (t) => {
  let submits = 0,
    uploads = 0,
    graph,
    views = 0
  const s = await setup(t, (req, data) => {
    if (req.url === '/upload/image') {
      uploads++
      return { name: 'frame.png', subfolder: 'demo' }
    }
    if (req.url === '/prompt') {
      submits++
      graph = JSON.parse(data).prompt
      return { prompt_id: 'local' }
    }
    if (req.url === '/history/local') return { local: { outputs: { 9: { gifs: [{ filename: 'demo.mp4' }] } } } }
    return ++views === 1 ? Buffer.from('not video') : mp4
  })
  const provider = {
    kind: 'motion',
    base: s.base,
    inputs: ['1'],
    positive: '2',
    output: '9',
    graph: {
      1: { class_type: 'LoadImage', inputs: { image: '' } },
      2: { class_type: 'CLIPTextEncode', inputs: { text: '' } },
      3: { class_type: 'Sampler', inputs: { positive: ['2', 0], frame: ['1', 0] } },
      9: { class_type: 'VHS_VideoCombine', inputs: { images: ['3', 0] } },
    },
  }
  const target = s.shots[0]
  const items = [{ target, source: await s.pin(target, await png('red')), seconds: null }]
  assert.equal((await film(s, items, { ...provider, inputs: ['4'] })).error, 'clipMapping')
  assert.equal((await film(s, items, { ...provider, base: 'http://example.org' })).error, 'clipConfig')
  const {
    clips: [{ uid }],
  } = await film(s, items, provider)
  await s.media.drain()
  assert.equal((await s.media.execute({ op: 'album', id: s.id })).clips[0].error, 'clipInvalid')
  assert.equal(graph[1].inputs.image, 'demo/frame.png')
  assert.match(graph[2].inputs.text, /跟随/)
  await s.call({ op: 'resumeClip', uid, key: '' })
  await s.media.drain()
  assert.equal((await s.media.execute({ op: 'album', id: s.id })).clips[0].state, 'ready')
  assert.deepEqual([submits, uploads, views], [1, 1, 2])
})

test('stopping queued video work prevents dispatch and a running job protects its source', async (t) => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let requests = 0
  const s = await setup(t, async () => {
    requests++
    started.resolve()
    await release.promise
    return {}
  })
  const items = []
  for (const target of s.shots.slice(0, 2))
    items.push({ target, source: await s.pin(target, await frame()), seconds: 5 })
  const { clips } = await film(s, items)
  await Promise.race([started.promise, sleep(2000, undefined, { ref: false })])
  await s.call({ op: 'choose', uid: items[0].source, previous: items[0].source })
  assert.equal((await s.call({ op: 'discardImage', uid: items[0].source })).error, 'imageUsed')
  for (const c of clips) await s.call({ op: 'stopClip', uid: c.uid })
  release.resolve()
  await s.media.drain()
  assert.equal(requests, 1)
  assert.ok((await s.media.execute({ op: 'album', id: s.id })).clips.every((c) => c.state === 'cancelled'))
})

test('upgrading the first studio schema preserves project content and version', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const row = repository(db, 'local').execute({ op: 'create', data: sample() })
    db.exec(
      'DROP TRIGGER drop_mix; DROP TABLE masters; DROP TABLE master_parts; DROP TABLE mixes; DROP TABLE sounds; DROP TABLE speeches; DROP TRIGGER drop_clips; DROP TABLE clips; DROP TABLE clip_parts; DROP TRIGGER drop_pictures; DROP TABLE pictures; PRAGMA user_version=1',
    )
    const store = repository(db, 'local')
    const upgraded = store.execute({ op: 'read', id: row.id })
    assert.deepEqual(upgraded.data, row.data)
    assert.equal(upgraded.version, row.version)
    assert.equal(db.prepare('SELECT count(*) AS count FROM pictures').get().count, 0)
  } finally {
    db.close()
  }
})

test('Seedream submits text, a single PNG or an ordered set of PNGs to Ark', async (t) => {
  const requests = []
  const result = await png('blue')
  const s = await setup(t, (req, data) => {
    requests.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(data) })
    return { data: [{ b64_json: result.toString('base64') }] }
  })
  const config = { kind: 'seedream', base: s.base, model: 'ep-test', key: 'dummy', size: 'project' }
  const portrait = [{ target: s.person, refs: [] }]
  assert.equal((await s.paint(portrait, { ...config, key: '' })).error, 'imageAuth')
  await s.paint(portrait, config)
  await s.media.drain()
  const actor = await s.pin(s.person, await png('red'))
  await s.paint([{ target: s.shots[0], refs: [actor] }], config)
  await s.media.drain()
  const place = await s.pin(s.location, result)
  await s.paint([{ target: s.shots[0], refs: [actor, place] }], config, 'require')
  await s.media.drain()
  assert.equal(requests.length, 3)
  for (const { path, auth, body } of requests) {
    assert.equal(path, '/images/generations')
    assert.equal(auth, 'Bearer dummy')
    assert.equal(body.model, 'ep-test')
    assert.equal(body.size, '1440x2560')
    assert.equal(body.response_format, 'b64_json')
  }
  const ref = (id) => 'data:image/png;base64,' + Buffer.from(s.media.image(id)).toString('base64')
  assert.ok(!('image' in requests[0].body))
  assert.equal(requests[1].body.image, ref(actor))
  assert.deepEqual(requests[2].body.image, [ref(actor), ref(place)])
  assert.ok(!JSON.stringify(await s.album()).includes('dummy'))
  assert.ok((await s.album()).every((x) => x.state === 'ready'))
})

test('basic ComfyUI lists checkpoints and submits text only after reference validation', async (t) => {
  const result = await png('blue')
  let graph
  const s = await setup(t, (req, body) => {
    if (req.url === '/object_info/CheckpointLoaderSimple')
      return { CheckpointLoaderSimple: { input: { required: { ckpt_name: [['demo.safetensors']] } } } }
    if (req.url === '/prompt') {
      graph = JSON.parse(body).prompt
      return { prompt_id: 'basic' }
    }
    if (req.url === '/history/basic') return { basic: { outputs: { 9: { images: [{ filename: 'frame.png' }] } } } }
    return result
  })
  const { names } = await s.media.execute({ op: 'checkpoints', base: s.base })
  assert.deepEqual(names, ['demo.safetensors'])
  const config = { kind: 'basic', base: s.base, checkpoint: names[0] }
  const actor = await s.pin(s.person, result)
  assert.equal((await s.paint([{ target: s.shots[0], refs: [actor] }], config)).error, 'imageBasicRefs')
  await s.paint([{ target: s.shots[0], refs: [] }], config, 'text')
  await s.media.drain()
  assert.equal(graph[4].inputs.ckpt_name, names[0])
  assert.equal(graph[5].inputs.height, 1024)
  assert.match(graph[6].inputs.text, /逆光/)
  assert.equal((await s.album())[0].state, 'ready')
})

test('cloud batch sends the pinned character and location pixels in order and never replaces a selected image', async (t) => {
  const result = await png('#123456')
  const requests = []
  const s = await setup(t, (req, body) => {
    requests.push({ path: req.url, body, auth: req.headers.authorization })
    return { data: [{ b64_json: result.toString('base64') }] }
  })
  const actor = await s.pin(s.person, await png('red'))
  const place = await s.pin(s.location, await png('blue'))
  const items = s.shots.slice(0, 2).map((target) => ({ target, refs: [actor, place] }))
  assert.equal((await s.paint(items)).pictures.filter((x) => x.state === 'queued').length, 2)
  await s.media.drain()
  const rows = await s.album()
  assert.equal(rows.length, 4)
  assert.equal(requests.length, 2)
  for (const req of requests) {
    assert.equal(req.path, '/images/edits')
    assert.equal(req.auth, 'Bearer test-only')
    const idx = req.body.indexOf(s.media.image(actor))
    assert.ok(idx >= 0)
    assert.ok(req.body.indexOf(s.media.image(place)) > idx)
    assert.match(req.body.toString(), /参考图 1 林晚/)
    assert.match(req.body.toString(), /参考图 2 山顶站台/)
  }
  assert.ok(rows.every((x) => x.state === 'ready'))
  assert.equal(rows[0].width, 32)
  assert.equal(rows.filter((x) => x.pinned).length, 2)
  assert.ok(!JSON.stringify(rows).includes('test-only'))
  assert.equal((await s.call({ op: 'discardImage', uid: actor })).error, 'imageUsed')
  assert.equal((await s.call({ op: 'choose', uid: actor, previous: null })).error, 'conflict')
  await s.call({ op: 'choose', uid: actor, previous: actor })
  assert.equal((await s.paint(items)).error, 'conflict')
  assert.equal((await s.paint([{ target: s.shots[0], refs: [place] }], undefined, 'require')).error, 'imageMissing')
  assert.equal(requests.length, 2)
})

test('ComfyUI uploads the selected PNG, wires it into the actual output graph and retrieves only that output', async (t) => {
  let graph,
    upload,
    view,
    polls = 0
  const result = await png('green')
  const s = await setup(t, (req, body) => {
    if (req.url === '/upload/image') {
      upload = body
      return { name: 'test.png', subfolder: 'studio' }
    }
    if (req.url === '/prompt') {
      graph = JSON.parse(body).prompt
      return { prompt_id: 'one' }
    }
    if (req.url === '/history/one')
      return ++polls === 1
        ? {}
        : { one: { outputs: { 9: { images: [{ filename: 'ok.png', subfolder: 'frames', type: 'output' }] } } } }
    view = req.url
    return result
  })
  const uid = await s.pin(s.person, result)
  const config = {
    kind: 'comfy',
    base: s.base,
    positive: '6',
    output: '9',
    inputs: ['1'],
    graph: {
      1: { class_type: 'LoadImage', inputs: { image: 'placeholder' } },
      6: { class_type: 'CLIPTextEncode', inputs: { text: '' } },
      8: { class_type: 'MockSampler', inputs: { positive: ['6', 0], face: ['1', 0] } },
      9: { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
    },
  }
  const items = [{ target: s.shots[0], refs: [uid] }]
  assert.equal((await s.paint(items, { ...config, inputs: [] })).error, 'imageMapping')
  await s.paint(items, config)
  await s.media.drain()
  assert.ok(upload.includes(s.media.image(uid)))
  assert.equal(graph[1].inputs.image, 'studio/test.png')
  assert.match(graph[6].inputs.text, /逆光/)
  assert.equal(view, '/view?filename=ok.png&subfolder=frames&type=output')
  assert.equal((await s.album())[0].remote, 'one')
  assert.equal((await s.album())[0].state, 'ready')
})

test('batch cancellation before dispatch never issues the second paid call', async (t) => {
  const calls = []
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const s = await setup(t, async (req, body) => {
    calls.push([req.url, JSON.parse(body.toString())])
    started.resolve()
    await release.promise
    return { data: [{ b64_json: 'not-an-image' }] }
  })
  const batch = await s.paint([s.person, s.location].map((target) => ({ target, refs: [] })))
  await Promise.race([started.promise, sleep(2000, undefined, { ref: false })])
  assert.equal((await s.paint([{ target: s.person, refs: [] }])).error, 'imageBusy')
  await s.media.execute({ op: 'stopImage', id: s.id, uid: batch.pictures.find((x) => x.target === s.location).uid })
  release.resolve()
  await s.media.drain()
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '/images/generations')
  assert.match(calls[0][1].prompt, /定妆照/)
  assert.deepEqual(
    (await s.album()).map((x) => x.state),
    ['cancelled', 'failed'],
  )
})

test('malformed uploads, wrong owner and unsupported endpoints are rejected, project deletion removes BLOBs', async (t) => {
  const s = await setup(t, () => ({}))
  assert.equal((await s.call({ op: 'upload', target: s.person, bytes: 'bm90UE5H' })).error, 'imageInvalid')
  const uid = await s.pin(s.location, await png('black'))
  const other = gallery(s.db, 'another', repository(s.db, 'another'), new AbortController().signal)
  assert.equal(other.image(uid), undefined)
  assert.equal(
    (
      await s.paint([{ target: s.person, refs: [] }], {
        kind: 'cloud',
        base: 'http://example.com',
        model: 'demo',
        key: 'none',
        size: 'auto',
      })
    ).error,
    'imageConfig',
  )
  assert.ok(s.store.execute({ op: 'delete', id: s.id, version: 1 }).deleted)
  assert.equal(s.media.image(uid), undefined)
})
