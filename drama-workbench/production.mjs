/** Project-scoped mixes, speech cache and cancellable final exports. */
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { timeline, subtitles, newMix, cast, moods, speechModels, directionFor } from './timeline.mjs'
import { capabilities, ff, fit, problem, speak, speechId, lipAvailable } from './sound.mjs'
import { encode, normalizeSound } from './encode.mjs'

const id = z.uuid(),
  key = z.string().trim().max(4096)
const base = { id, version: z.int().positive(), revision: z.int().nonnegative() }
const gain = z.int().min(0).max(200)
const actor = {
  role: z.string().min(1).max(110),

  voice: z.string().trim().max(160),
  rate: z.int().min(60).max(180),
  gain,
}
const voice = z.discriminatedUnion('engine', [
  z.strictObject({ ...actor, engine: z.enum(['windows', 'doubao']) }),
  z.strictObject({
    ...actor,
    engine: z.literal('minimax'),
    model: z.enum(speechModels),
    emotion: z.enum(moods),
    voice: z.string().trim().min(1).max(160),
  }),
])
const point = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])
const direction = z.strictObject({
  episode: id,
  shot: id,
  role: z.string().min(1).max(110),
  emotion: z.enum(['inherit', ...moods]),
  sync: z.enum(['off', 'auto', 'manual']),
  source: id.optional(),
  mouth: z.tuple([point, point]).optional(),
})
const track = z.strictObject({
  uid: id,
  episode: id,
  shot: z.union([id, z.literal('')]),
  offset: z.int().nonnegative(),
  gain,
})
const mixSchema = z.strictObject({
  voices: z
    .array(voice)
    .max(1000)
    .refine((list) => new Set(list.map((v) => v.role)).size === list.length),
  directions: z.array(direction).max(5000).default([]),
  smart: z.boolean().default(false),
  original: gain,
  dub: z.boolean(),
  burn: z.boolean(),
  speakers: z.boolean(),
  quality: z.enum(['720p', '1080p']),
  tracks: z.array(track).max(2000),
})
const command = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('postState'), id }),
  z.strictObject({ op: z.literal('postSave'), ...base, mix: mixSchema }),
  z.strictObject({ op: z.literal('postRemove'), ...base, uid: id }),
  z.strictObject({
    op: z.literal('postTry'),
    ...base,
    profile: voice,
    text: z.string().trim().min(1).max(80),
    key,
  }),
  z.strictObject({
    op: z.literal('postImport'),
    ...base,
    kind: z.enum(['music', 'effect']),
    name: z.string().trim().min(1).max(255),
    data: z.instanceof(Buffer),
  }),
  z.strictObject({
    op: z.literal('postStart'),
    ...base,
    episode: z.union([id, z.literal('all')]),
    mode: z.enum(['dub', 'movie']),
    sources: z.array(id).max(5000),
    key,
  }),
  z.strictObject({ op: z.literal('postStop'), id, uid: id }),
  z.strictObject({ op: z.literal('postDelete'), id, uid: id }),
])

/** @param {import('node:sqlite').DatabaseSync} db Studio database.
 * @param {string} owner Host identity.
 * @param {object} store Versioned projects.
 * @param {AbortSignal} lifetime Plugin shutdown.
 * @param {Function} resolveMini Read the host MiniMax key for speech requests.
 * @returns Validated post-production operations and shutdown hooks.
 */
export function production(db, owner, store, lifetime, resolveMini = async () => undefined) {
  let tools, active
  const running = "state='running'"
  db.prepare(
    "DELETE FROM master_parts WHERE uid IN (SELECT uid FROM masters WHERE owner=? AND state='running')",
  ).run(owner)
  db.prepare(`UPDATE masters SET state='failed',error='postInterrupted' WHERE owner=? AND ${running}`).run(owner)
  function settings(project) {
    const row = db.prepare('SELECT revision,data FROM mixes WHERE owner=? AND project=?').get(owner, project)
    return row
      ? { revision: row.revision, mix: mixSchema.parse(JSON.parse(row.data)) }
      : { revision: 0, mix: newMix() }
  }
  function update(project, mix) {
    db.prepare(
      'INSERT INTO mixes VALUES(?,?,1,?) ON CONFLICT(owner,project) DO UPDATE SET revision=revision+1,data=excluded.data',
    ).run(owner, project, JSON.stringify(mix))
  }
  function assets(project) {
    return db
      .prepare('SELECT uid,name,kind,bytes FROM sounds WHERE owner=? AND project=? ORDER BY rowid DESC')
      .all(owner, project)
  }
  function sound(uid, project) {
    return db.prepare('SELECT data FROM sounds WHERE owner=? AND uid=? AND project=?').get(owner, uid, project)
      ?.data
  }
  function clips(project) {
    return db
      .prepare("SELECT target,uid FROM clips WHERE owner=? AND project=? AND state='ready' AND pinned=1")
      .all(owner, project)
  }
  function state(project, available) {
    return {
      ...settings(project),
      ...available,
      sounds: assets(project),
      cuts: clips(project),
      masters: db
        .prepare(
          'SELECT uid,title,created,stage,state,done,total,error,seconds,mime,bytes,version,revision FROM masters WHERE owner=? AND project=? ORDER BY rowid DESC',
        )
        .all(owner, project),
    }
  }
  function check(c) {
    const row = store.execute({ op: 'read', id: c.id })
    if (!row.data || row.version !== c.version || settings(c.id).revision !== c.revision) throw problem('conflict')
    return row.data
  }
  function validate(p, mix, project) {
    const entries = new Map(timeline(p, p.episodes).map((e) => [e.target, e]))
    const used = new Set()
    for (const d of mix.directions) {
      const key = 'shots/' + d.episode + '/' + d.shot
      const e = entries.get(key)
      if (!e?.cues.some((c) => c.role === d.role) || used.has(key)) throw problem('postConfig')
      used.add(key)
      if (d.sync !== 'off' && (!d.source || d.role === 'narrator')) throw problem('syncSource')
      if (d.sync === 'manual' && (!d.mouth || d.mouth[1][0] - d.mouth[0][0] < 0.008)) throw problem('syncPoints')
    }
    const bank = assets(project)
    const seen = new Set()
    for (const t of mix.tracks) {
      const episode = p.episodes.find((e) => e.id === t.episode)
      const length = t.shot
        ? episode?.shots.find((s) => s.id === t.shot)?.seconds
        : episode?.shots.reduce((n, s) => n + s.seconds, 0)
      if (!length || t.offset >= length * 1000) throw problem('soundTime')
      if (!bank.some((s) => s.uid === t.uid && s.kind === (t.shot ? 'effect' : 'music')))
        throw problem('soundMissing')
      if (!t.shot && seen.has(t.episode)) throw problem('musicDuplicate')
      if (!t.shot) seen.add(t.episode)
    }
  }
  async function record(c, line, profile, signal) {
    const args = [owner, c.id, speechId(line, profile)]
    const cached = db.prepare('SELECT data FROM speeches WHERE owner=? AND project=? AND hash=?').get(...args)
    if (cached) return Buffer.from(cached.data)
    const data = await speak(
      line,
      profile,
      profile.engine === 'minimax' ? await resolveMini() : c.key || process.env.DSH_TTS_API_KEY,
      signal,
    )
    signal.throwIfAborted()
    db.prepare('INSERT OR IGNORE INTO speeches SELECT owner,id,?,? FROM projects WHERE owner=? AND id=?').run(
      args[2],
      data,
      owner,
      c.id,
    )
    return data
  }
  function start(c, p, mix, available) {
    if (active) throw problem('postBusy')
    if (!available.ffmpeg) throw problem('ffMissing')
    const episodes = p.episodes.filter((e) => c.episode === 'all' || e.id === c.episode)
    if (!episodes.length || episodes.some((e) => !e.shots.length)) throw problem('postEmpty')
    const entries = timeline(p, episodes)
    const duration = entries.at(-1).end / 1000
    if (entries.length > 5000 || duration > 14400) throw problem('postLong')
    const profiles = new Map(cast(p, available.voices, mix).map((v) => [v.role, v]))
    if (c.mode === 'movie') {
      const pinned = new Map(clips(c.id).map((r) => [r.target, r.uid]))
      if (entries.length !== c.sources.length || entries.some((e, i) => pinned.get(e.target) !== c.sources[i]))
        throw problem('postMissing')
      entries.forEach((e, i) => {
        e.uid = c.sources[i]
        const d = directionFor(mix, e)
        if (d && d.sync !== 'off') {
          if (!mix.dub) throw problem('syncDub')
          if (!available.lip) throw problem('syncMissing')
          if (d.source !== e.uid) throw problem('syncSource')
          if (e.shot.seconds > 60) throw problem('syncLength')
        }
      })
      validate(p, { ...mix, tracks: mix.tracks.filter((t) => episodes.some((e) => t.episode === e.id)) }, c.id)
    } else if (!entries.some((e) => e.cues.length)) throw problem('postSilent')
    if (c.mode === 'dub' || mix.dub)
      for (const entry of entries)
        for (const cue of entry.cues) {
          const profile = profiles.get(cue.role)
          if (cue.to - cue.from < 120) throw problem('voiceTooLong')
          if (!profile?.voice || (profile.engine === 'windows' && !available.voices.includes(profile.voice)))
            throw problem('voiceOffline')
          if (profile.engine === 'minimax' && !available.miniKeyed) throw problem('miniKey')
          if (profile.engine === 'doubao' && !c.key && !available.keyed) throw problem('voiceKey')
        }
    const uid = crypto.randomUUID()
    const title = c.episode === 'all' ? p.title : episodes[0].title
    const mime = c.mode === 'dub' ? 'audio/mp4' : 'video/mp4'
    const srt = subtitles(entries, mix.speakers)
    db.prepare(
      "INSERT INTO masters(owner,project,uid,title,created,stage,state,done,total,seconds,mime,srt,version,revision) VALUES(?,?,?,?,?,'dubbing','running',0,?,?,?,?,?,?)",
    ).run(owner, c.id, uid, title, Date.now(), entries.length, duration, mime, srt, c.version, c.revision)
    const controller = new AbortController()
    const signal = AbortSignal.any([lifetime, controller.signal, AbortSignal.timeout(6 * 3600000)])
    const progress = (stage, n) =>
      db.prepare('UPDATE masters SET stage=?,done=? WHERE owner=? AND uid=?').run(stage, n, owner, uid)
    async function run() {
      let cwd
      try {
        cwd = await mkdtemp(join(tmpdir(), 'yingxu-'))
        const result = await encode({
          signal,
          cwd,
          entries,
          mix,
          profiles,
          mode: c.mode,
          aspect: p.aspect,
          progress,
          record: (line, profile) => record(c, line, profile, signal),
          sound: (key) => {
            const data = sound(key, c.id)
            if (!data) throw problem('soundMissing')
            return data
          },
          *parts(entry) {
            const row = db
              .prepare(
                "SELECT bytes FROM clips WHERE owner=? AND project=? AND uid=? AND target=? AND state='ready'",
              )
              .get(owner, c.id, entry.uid, entry.target)
            if (!row) throw problem('postMissing')
            const read = db.prepare('SELECT data FROM clip_parts WHERE uid=? AND n=?')
            for (let n = 0; n * 1048576 < row.bytes; n++) {
              const part = read.get(entry.uid, n)
              if (!part) throw problem('postMissing')
              yield part.data
            }
          },
        })
        progress('packaging', entries.length)
        const file = await open(result.path, 'r')
        try {
          const size = (await file.stat()).size
          if (!size) throw problem('encodeError')
          const put = db.prepare('INSERT INTO master_parts VALUES(?,?,?)')
          const buffer = Buffer.alloc(1048576)
          for (let n = 0; n * buffer.length < size; n++) {
            const { bytesRead } = await file.read(buffer, 0, buffer.length, n * buffer.length)
            signal.throwIfAborted()
            if (bytesRead !== Math.min(size - n * buffer.length, buffer.length)) throw problem('encodeError')
            put.run(uid, n, buffer.subarray(0, bytesRead))
          }
          db.prepare("UPDATE masters SET bytes=?,done=total,state='ready' WHERE owner=? AND uid=?").run(
            size,
            owner,
            uid,
          )
        } finally {
          await file.close()
        }
      } catch (error) {
        const reason = lifetime.aborted
          ? 'postInterrupted'
          : signal.aborted
            ? 'postStopped'
            : error instanceof HarnessError
              ? error.message
              : 'encodeError'
        db.prepare('DELETE FROM master_parts WHERE uid=?').run(uid)
        db.prepare('UPDATE masters SET state=?,error=? WHERE owner=? AND uid=?').run(
          controller.signal.aborted ? 'cancelled' : 'failed',
          reason,
          owner,
          uid,
        )
      } finally {
        if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
      }
    }
    active = {
      uid,
      project: c.id,
      controller,
      promise: run()
        .catch((error) => console.error('Studio export storage failed', error.code))
        .finally(() => {
          active = undefined
        }),
    }
  }

  async function execute(raw, signal) {
    const parsed = command.safeParse(raw)
    if (!parsed.success) return { error: 'postConfig' }
    const c = parsed.data
    try {
      tools ??= capabilities(lifetime)
      const available = { ...(await tools), miniKeyed: Boolean(await resolveMini()), lip: lipAvailable() }
      signal.throwIfAborted()
      if (c.op === 'postStop') {
        if (active?.project !== c.id || active.uid !== c.uid) throw problem('conflict')
        active.controller.abort()
        await active.promise
      } else if (c.op === 'postDelete') {
        if (
          !db
            .prepare("DELETE FROM masters WHERE owner=? AND project=? AND uid=? AND state!='running'")
            .run(owner, c.id, c.uid).changes
        )
          throw problem('conflict')
      } else if (c.op !== 'postState') {
        const p = check(c)
        if (c.op === 'postTry') {
          if (!available.ffmpeg) throw problem('ffMissing')
          if (!c.profile.voice) throw problem('voiceOffline')
          const raw = await record(c, { text: c.text }, c.profile, signal)
          const pcm = await fit(raw, c.profile, 60000, signal)
          const mp3 = await ff(['-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0', '-f', 'mp3', 'pipe:1'], {
            signal,
            input: pcm,
          })
          return { audio: mp3.toString('base64') }
        }
        if (c.op === 'postImport') {
          if (!available.ffmpeg) throw problem('ffMissing')
          const data = await normalizeSound(c.data, signal)
          check(c)
          db.prepare('INSERT INTO sounds VALUES(?,?,?,?,?,?,?)').run(
            owner,
            c.id,
            crypto.randomUUID(),
            c.name,
            c.kind,
            data.length,
            data,
          )
        }
        if (c.op === 'postSave') {
          validate(p, c.mix, c.id)
          update(c.id, c.mix)
        }
        if (c.op === 'postRemove') {
          if (active?.project === c.id || settings(c.id).mix.tracks.some((t) => t.uid === c.uid))
            throw problem('soundUsed')
          db.prepare('DELETE FROM sounds WHERE owner=? AND project=? AND uid=?').run(owner, c.id, c.uid)
        }
        if (c.op === 'postStart') start(c, p, settings(c.id).mix, available)
      }
      return state(c.id, available)
    } catch (error) {
      if (error instanceof HarnessError) return { error: error.message }
      throw error
    }
  }
  function prune(project, p) {
    if (!p) {
      if (active?.project === project) active.controller.abort()
      return
    }
    const { mix } = settings(project)
    const tracks = mix.tracks.filter((t) => {
      const ep = p.episodes.find((e) => e.id === t.episode)
      return ep?.shots.length && (!t.shot || ep.shots.some((s) => s.id === t.shot))
    })
    const valid = new Map(timeline(p, p.episodes).map((e) => [e.target, e]))
    const directions = mix.directions.filter((d) =>
      valid.get('shots/' + d.episode + '/' + d.shot)?.cues.some((c) => c.role === d.role),
    )
    if (tracks.length !== mix.tracks.length || directions.length !== mix.directions.length)
      update(project, { ...mix, tracks, directions })
  }
  return {
    execute,
    sound,
    prune,
    drain: () => active?.promise,
    srt: (key) => db.prepare('SELECT srt FROM masters WHERE owner=? AND uid=?').get(owner, key)?.srt,
  }
}
