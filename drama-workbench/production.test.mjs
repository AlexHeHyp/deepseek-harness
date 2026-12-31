/** Keyless timeline, speech transport and real encoder integration checks. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { repository } from './store.mjs'
import { gallery } from './gallery.mjs'
import { sample } from './zh.mjs'
import { cast, timeline, subtitles, newMix } from './timeline.mjs'
import { capabilities, doubao, ff } from './sound.mjs'
import { production } from './production.mjs'

test('dialogue maps named speakers, anonymous narration and multiple episodes to a continuous SRT', () => {
  const p = sample()
  const [one, two] = p.episodes
  one.shots = one.shots.slice(0, 1)
  one.shots[0].dialogue = '林晚：你好。\n程野: 明天见'
  one.shots[0].seconds = 4
  two.shots = [{ ...one.shots[0], id: crypto.randomUUID(), dialogue: '夜幕降临。' }]
  const rows = timeline(p, [one, two])
  assert.deepEqual(
    rows.flatMap((r) => r.cues.map((c) => c.role)),
    [p.characters[0].id, p.characters[1].id, 'narrator'],
  )
  assert.equal(
    subtitles(rows, true),
    '1\n00:00:00,000 --> 00:00:02,000\n林晚：你好。\n\n2\n00:00:02,000 --> 00:00:04,000\n程野：明天见\n\n3\n00:00:04,000 --> 00:00:08,000\n旁白：夜幕降临。\n',
  )
  const mix = newMix()
  mix.voices.push({ role: p.characters[0].id, engine: 'doubao', voice: 'chosen', rate: 95, gain: 70 })
  assert.equal(cast(p, ['first', 'second'], mix)[1].voice, 'chosen')
})

test('Doubao speech joins split responses in order and keeps the key out of the request body', async () => {
  const line = { text: '明天见。' },
    v = { voice: 'speaker-id' },
    signal = AbortSignal.timeout(5000)
  const audio = await doubao(line, v, 'test-only', signal, async (url, init) => {
    assert.equal(url, 'https://openspeech.bytedance.com/api/v3/tts/unidirectional')
    assert.equal(init.headers['X-Api-Key'], 'test-only')
    assert.equal(init.headers['X-Api-Resource-Id'], 'seed-tts-2.0')
    assert.equal(init.redirect, 'error')
    assert.deepEqual(JSON.parse(init.body), {
      req_params: { text: line.text, speaker: v.voice, audio_params: { format: 'pcm', sample_rate: 24000 } },
    })
    return {
      ok: true,
      body: [Buffer.from('{"code":0,"da'), Buffer.from('ta":"AQI="}{"code":0,"data":"AwQ="}\n{"code":20000000}')],
    }
  })
  assert.deepEqual([...audio], [1, 2, 3, 4])
  await assert.rejects(doubao(line, v, '', signal), /voiceKey/)
  await assert.rejects(
    doubao(line, v, 'test-only', signal, async () => new Response('{"code":500}')),
    /voiceRemote/,
  )
})

function fixture(t, resolveMini) {
  const db = new DatabaseSync(':memory:')
  const abort = new AbortController()
  const store = repository(db, 'local'),
    post = production(db, 'local', store, abort.signal, resolveMini),
    media = gallery(db, 'local', store, abort.signal)
  const p = sample()
  const [one, two] = p.episodes
  one.shots = one.shots.slice(0, 1)
  one.shots[0].seconds = 2
  one.shots[0].dialogue = '旁白：天快黑了。'
  two.shots = [{ ...one.shots[0], id: crypto.randomUUID(), seconds: 1, dialogue: '程野：好。' }]
  p.episodes = [one, two]
  const { id, version } = store.execute({ op: 'create', data: p })
  const op = (op, data = {}) => post.execute({ id, op, version, revision: 0, ...data }, abort.signal)
  const state = () => post.execute({ id, op: 'postState' }, abort.signal)
  t.after(async () => {
    abort.abort()
    await post.drain()
    await media.drain()
    db.close()
  })
  return { op, state, p, db, id, version, post, media, store, signal: abort.signal }
}

test('MiniMax auditions use only the host key and isolate voice, model and emotion recordings', async (t) => {
  const { op, db, state } = fixture(t, async () => 'test-voice-host')
  const profile = {
    role: 'narrator',
    engine: 'minimax',
    model: 'speech-2.8-hd',
    voice: 'female-chengshu',
    emotion: 'calm',
    gain: 100,
    rate: 100,
  }
  const req = { text: '晚安。', profile, key: 'other-provider' }
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const payload = JSON.parse(init.body)
    calls.push({ url, init, payload })
    if (payload.voice_setting.emotion === 'angry') return Response.json({ base_resp: { status_code: 2068 } })
    if (payload.voice_setting.emotion === 'fearful')
      return Response.json({ base_resp: { status_code: 0 }, data: { audio: 'bad' } })
    return Response.json({ base_resp: { status_code: 0 }, data: { audio: Buffer.alloc(24000, 4).toString('hex') } })
  })
  if (!(await state()).ffmpeg) return t.skip('FFmpeg required')
  for (const changes of [
    {},
    { rate: 125 },
    { emotion: 'sad' },
    { voice: 'new-speaker' },
    { model: 'speech-2.8-turbo' },
    { emotion: 'auto' },
  ]) {
    const result = await op('postTry', { ...req, profile: { ...profile, ...changes } })
    assert.ok(result.audio?.length > 100, result.error)
  }
  assert.equal(calls.length, 5)
  for (const { url, init, payload } of calls) {
    assert.equal(url, 'https://api.minimax.cn/v1/t2a_v2')
    assert.equal(init.headers.authorization, 'Bearer test-voice-host')
    assert.equal(init.redirect, 'error')
    assert.equal(init.body.includes('test-voice-host'), false)
    assert.deepEqual(payload.audio_setting, { format: 'pcm', sample_rate: 24000, channel: 1 })
  }
  assert.equal(calls.at(-1).payload.voice_setting.emotion, undefined)
  assert.equal((await op('postTry', { ...req, profile: { ...profile, emotion: 'angry' } })).error, 'miniAccess')
  assert.equal(
    (await op('postTry', { ...req, profile: { ...profile, emotion: 'fearful' } })).error,
    'miniSpeechError',
  )
  assert.equal(
    (await op('postTry', { ...req, profile: { ...profile, base: 'https://example.org' } })).error,
    'postConfig',
  )
  assert.equal(db.prepare('SELECT count(*) AS n FROM speeches').get().n, 5)
})

test('shot settings reject missing speakers, narrator sync and incomplete manual anchors', async (t) => {
  const { op, p } = fixture(t)
  const e = timeline(p, p.episodes)[1]
  const d = {
    role: e.cues[0].role,
    shot: e.shot.id,
    episode: e.ep,
    emotion: 'sad',
    sync: 'manual',
    source: crypto.randomUUID(),
  }
  const save = (changes) => op('postSave', { mix: { ...newMix(), directions: [{ ...d, ...changes }] } })
  assert.equal((await save({ role: 'not in this shot' })).error, 'postConfig')
  assert.equal((await save({})).error, 'syncPoints')
  const first = timeline(p, p.episodes)[0]
  assert.equal((await save({ role: 'narrator', shot: first.shot.id, episode: first.ep })).error, 'syncSource')
  assert.equal(
    (
      await save({
        mouth: [
          [0.3, 0.5],
          [0.4, 0.5],
        ],
      })
    ).revision,
    1,
  )
})

test('mix edits check revisions and reject missing tracks and stale episode offsets', async (t) => {
  const { op, p, state, id, db } = fixture(t)
  const ep = p.episodes[0]
  const mix = newMix()
  assert.equal((await op('postSave', { mix })).revision, 1)
  assert.equal((await op('postSave', { mix })).error, 'conflict')
  mix.tracks = [{ uid: crypto.randomUUID(), episode: ep.id, shot: ep.shots[0].id, offset: 2000, gain: 90 }]
  assert.equal((await op('postSave', { mix, revision: 1 })).error, 'soundTime')
  mix.tracks[0].offset = 0
  assert.equal((await op('postSave', { mix, revision: 1 })).error, 'soundMissing')
  assert.deepEqual((await state()).mix, newMix())
  const other = production(db, 'another', repository(db, 'another'), new AbortController().signal)
  assert.equal((await other.execute({ id, op: 'postState' }, AbortSignal.timeout(20000))).revision, 0)
})

test(
  'FFmpeg joins two episodes, retains source audio, mixes timed effects and serves a playable MP4',
  { timeout: 120000 },
  async (t) => {
    const { op, state, p, id, version, media, post, signal, db, store } = fixture(t)
    if (!(await capabilities(signal)).ffmpeg) return t.skip('Install FFmpeg or set DSH_FFMPEG')
    const cwd = await mkdtemp(join(tmpdir(), 'studio-test-'))
    t.after(() => rm(cwd, { recursive: true, force: true }))
    const sources = []
    for (const [i, e] of p.episodes.entries()) {
      const target = 'shots/' + e.id + '/' + e.shots[0].id
      await ff(
        [
          '-f',
          'lavfi',
          '-i',
          'color=c=' + (i ? 'red' : 'blue') + ':s=320x480:r=24',
          '-f',
          'lavfi',
          '-i',
          'anullsrc',
          '-t',
          '1.25',
          '-c:v',
          'libx264',
          '-c:a',
          'aac',
          'in.mp4',
        ],
        { cwd, signal },
      )
      const {
        clips: [{ uid }],
      } = await media.execute({ op: 'importClip', id, version, target, bytes: await readFile(join(cwd, 'in.mp4')) })
      await media.execute({ op: 'pickClip', id, version, uid, previous: null })
      sources.push(uid)
    }
    const silent = await ff(['-f', 'lavfi', '-i', 'anullsrc', '-t', '0.5', '-f', 'wav', 'pipe:1'], { signal })
    const fx = await ff(['-f', 'lavfi', '-i', 'sine=frequency=700:duration=0.25', '-f', 'wav', 'pipe:1'], {
      signal,
    })
    const music = (await op('postImport', { name: 'bed.wav', kind: 'music', data: silent })).sounds[0].uid
    const effect = (await op('postImport', { name: 'cue.wav', kind: 'effect', data: fx })).sounds[0].uid
    const mix = {
      ...newMix(),
      original: 50,
      dub: false,
      tracks: [
        { episode: p.episodes[0].id, shot: '', uid: music, offset: 0, gain: 20 },
        { episode: p.episodes[0].id, shot: p.episodes[0].shots[0].id, uid: effect, offset: 500, gain: 100 },
      ],
    }
    assert.equal((await op('postSave', { mix })).revision, 1)
    assert.equal((await op('postRemove', { uid: music, revision: 1 })).error, 'soundUsed')
    const request = { episode: 'all', mode: 'movie', sources, revision: 1, key: '' }
    assert.equal((await op('postStart', { ...request, sources: [] })).error, 'postMissing')
    const {
      masters: [first],
    } = await op('postStart', request)
    assert.equal((await op('postStart', request)).error, 'postBusy')
    await post.execute({ op: 'postStop', id, uid: first.uid }, signal)
    assert.equal((await state()).masters[0].state, 'cancelled')
    await op('postStart', request)
    await post.drain()
    const master = (await state()).masters[0]
    assert.equal(master.state, 'ready', master.error)
    assert.equal(master.seconds, 3)
    assert.match(post.srt(master.uid), /00:00:02,000 --> 00:00:03,000/)
    const parts = db.prepare('SELECT data FROM master_parts WHERE uid=? ORDER BY n').all(master.uid)
    await writeFile(join(cwd, 'out.mp4'), Buffer.concat(parts.map((p) => p.data)))
    const pcm = await ff(['-i', 'out.mp4', '-ar', '24000', '-ac', '1', '-f', 's16le', 'pipe:1'], { signal, cwd })
    assert.ok(Math.abs(pcm.length / 48000 - 3) < 0.05)
    assert.ok(pcm.subarray(26000, 32000).some((x) => x))
    assert.ok(!pcm.subarray(1000, 15000).some((x) => x))
    for (const [time, channel] of [
      ['1.7', 2],
      ['2.3', 0],
    ]) {
      const rgb = await ff(
        [
          '-ss',
          time,
          '-i',
          'out.mp4',
          '-frames:v',
          '1',
          '-vf',
          'scale=1:1',
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { signal, cwd },
      )
      assert.ok(rgb[channel] > 150)
    }
    const summary = store.execute({ op: 'list' }).projects[0]
    assert.equal(summary.exports, 1)
    assert.equal(summary.videos, 2)
    const smart = {
      ...mix,
      smart: true,
      dub: true,
      voices: timeline(p, p.episodes).flatMap((e) =>
        e.cues.map((c) => ({ role: c.role, engine: 'doubao', voice: 'stub', rate: 100, gain: 100 })),
      ),
    }
    t.mock.method(
      globalThis,
      'fetch',
      async () => new Response(JSON.stringify({ code: 0, data: Buffer.alloc(24000, 7).toString('base64') })),
    )
    const saved = await op('postSave', { revision: 1, mix: smart })
    assert.equal(saved.revision, 2)
    const last = await op('postStart', { ...request, revision: 2, key: 'test-only' })
    assert.ok(last.masters, last.error)
    await post.drain()
    const optimized = (await state()).masters[0]
    assert.equal(optimized.state, 'ready', optimized.error)
    assert.equal(optimized.seconds, master.seconds)
    store.execute({ op: 'delete', id, version })
    for (const table of ['master_parts', 'masters', 'sounds', 'mixes'])
      assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0)
  },
)
