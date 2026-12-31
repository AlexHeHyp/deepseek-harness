/** Durable picture versions and serial, explicitly submitted image jobs. */
import { clips, clipCommands } from './clips.mjs'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { subject, slots, direction } from './pictures.mjs'
import { arkBase, checkpoints, connected, failure, generate, provider, raster } from './providers.mjs'

const uid = z.uuid()
const target = z
  .string()
  .max(100)
  .refine((key) => {
    const parts = key.split('/')
    return (
      (parts[0] === 'shots'
        ? parts.length === 3
        : ['characters', 'scenes'].includes(parts[0]) && parts.length === 2) &&
      parts.slice(1).every((x) => uid.safeParse(x).success)
    )
  })
const current = { id: uid, version: z.int().positive() }
const input = z.discriminatedUnion('op', [
  ...clipCommands,
  z.strictObject({ op: z.literal('checkpoints'), base: z.string() }),
  z.strictObject({ op: z.literal('album'), id: uid }),
  z.strictObject({ op: z.literal('upload'), ...current, target, bytes: z.string().max(8000000) }),
  z.strictObject({ op: z.literal('choose'), ...current, uid, previous: uid.nullable() }),
  z.strictObject({ op: z.literal('discardImage'), ...current, uid }),
  z.strictObject({ op: z.literal('stopImage'), id: uid, uid }),
  z.strictObject({
    op: z.literal('paint'),
    ...current,
    provider,
    extra: z.string().max(2000),
    mode: z.enum(['require', 'available', 'text']),
    items: z
      .array(z.strictObject({ target, refs: z.array(uid).max(16) }))
      .min(1)
      .max(100),
  }),
])
const pending = "state IN ('queued','running')"
const columns = 'uid,target,created,provider,state,error,pinned,width,height,remote,refs,prompt'

/** @param {import('node:sqlite').DatabaseSync} db Studio database.
 * @param {string} owner Host identity.
 * @param {object} store Project repository.
 * @param {AbortSignal} lifetime Plugin disposal.
 * @param {string} videoBase Fixed Ark endpoint, replaceable for isolated HTTP fixtures.
 * @param {Function} resolveMini Read the host credential without exposing it to the client.
 * @returns Authenticated handlers and queue teardown.
 */
export function gallery(db, owner, store, lifetime, videoBase = arkBase, resolveMini = async () => undefined) {
  const base = process.env.DSH_IMAGE_BASE_URL?.replace(/\/+$/, '') || 'https://api.openai.com/v1'
  const settings = {
    arkBase,
    seedance: process.env.DSH_SEEDANCE_MODEL || 'doubao-seedance-2-0-260128',
    arkKeyed: Boolean(process.env.ARK_API_KEY),
    arkModel: process.env.DSH_SEEDREAM_MODEL || 'doubao-seedream-5-5-261028',
    base,
    model: process.env.DSH_IMAGE_MODEL || 'gpt-image-2.5-flare',
    keyed: Boolean(process.env.DSH_IMAGE_API_KEY),
    comfy: process.env.DSH_COMFY_URL || 'http://127.0.0.1:8188',
  }
  const videos = clips({ db, owner, lifetime, transaction, image, videoBase })
  const jobs = new Map()
  let tail = Promise.resolve()
  db.prepare(`UPDATE pictures SET state='failed',error='imageInterrupted' WHERE owner=? AND ${pending}`).run(owner)

  function album(id) {
    const pictures = db
      .prepare(`SELECT ${columns} FROM pictures WHERE owner=? AND project=? ORDER BY rowid DESC`)
      .all(owner, id)
      .map((row) => ({ ...row, refs: JSON.parse(row.refs) }))
    return { pictures, settings, clips: videos.list(id) }
  }
  function image(key, small = false) {
    return db
      .prepare(
        `SELECT ${small ? 'thumb' : 'data'} AS bytes FROM pictures WHERE owner=? AND uid=? AND state='ready'`,
      )
      .get(owner, key)?.bytes
  }
  function insert(id, job, source) {
    db.prepare(
      `INSERT INTO pictures(owner,project,uid,target,created,provider,prompt,refs,state)
      VALUES(?,?,?,?,?,?,?,?,'queued')`,
    ).run(owner, id, job.uid, job.target, Date.now(), source, job.prompt, JSON.stringify(job.refs))
  }
  function complete(key, result) {
    db.prepare(
      `UPDATE pictures SET state='ready',data=?,thumb=?,width=?,height=?
      WHERE owner=? AND uid=? AND ${pending}`,
    ).run(result.data, result.thumb, result.width, result.height, owner, key)
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function schedule(job, config) {
    const controller = new AbortController()
    jobs.set(job.uid, { controller, project: job.project })
    tail = tail
      .then(async () => {
        const args = [owner, job.uid]
        if (
          !db.prepare("UPDATE pictures SET state='running' WHERE owner=? AND uid=? AND state='queued'").run(...args)
            .changes
        )
          return
        const signal = AbortSignal.any([lifetime, controller.signal, AbortSignal.timeout(600000)])
        try {
          signal.throwIfAborted()
          const images = job.refs.map((x) => image(x.picture))
          if (images.some((x) => !x)) throw failure('imageMissing')
          const result = await generate(config, job, images, signal, (remote) => {
            db.prepare('UPDATE pictures SET remote=? WHERE owner=? AND uid=?').run(remote, ...args)
          })
          signal.throwIfAborted()
          complete(job.uid, result)
        } catch (error) {
          const reason = lifetime.aborted
            ? 'imageInterrupted'
            : signal.aborted
              ? 'imageUnknown'
              : error instanceof HarnessError
                ? error.message
                : 'imageNetwork'
          db.prepare(`UPDATE pictures SET state='failed',error=? WHERE owner=? AND uid=? AND state='running'`).run(
            reason,
            ...args,
          )
        }
      })
      .catch((error) => console.error('Studio picture storage failed', error.name, error.code))
      .finally(() => jobs.delete(job.uid))
  }
  function paint(c, p, rows) {
    const config = c.provider
    if (config.kind === 'seedream' && !config.key) {
      if (config.base !== arkBase || !process.env.ARK_API_KEY) throw failure('imageAuth')
      config.key = process.env.ARK_API_KEY
    }
    if (config.kind === 'cloud' && !config.key) {
      if (config.base !== base || !process.env.DSH_IMAGE_API_KEY) throw failure('imageAuth')
      config.key = process.env.DSH_IMAGE_API_KEY
    }
    const seen = new Set()
    const batch = c.items.map((item) => {
      if (!subject(p, item.target)) throw failure('conflict')
      if (
        seen.has(item.target) ||
        rows.some((x) => x.target === item.target && ['queued', 'running'].includes(x.state))
      )
        throw failure('imageBusy')
      seen.add(item.target)
      const required = slots(p, item.target, rows)
      const refs = c.mode === 'text' ? [] : required.filter((x) => x.picture)
      if (c.mode === 'require' && refs.length !== required.length) throw failure('imageMissing')
      if (JSON.stringify(item.refs) !== JSON.stringify(refs.map((x) => x.picture))) throw failure('conflict')
      if (config.kind === 'seedream' && refs.length > 10) throw failure('imageArkLimit')
      if (config.kind === 'basic' && refs.length) throw failure('imageBasicRefs')
      if (!connected(config, refs.length)) throw failure('imageMapping')
      let total = 0
      for (const ref of refs) {
        const info = db
          .prepare('SELECT width,height,length(data) AS bytes FROM pictures WHERE owner=? AND uid=?')
          .get(owner, ref.picture)
        if (
          config.kind === 'seedream' &&
          (Math.min(info.width, info.height) < 15 ||
            Math.max(info.width, info.height) > 16 * Math.min(info.width, info.height))
        )
          throw failure('imageArkAspect')
        if (
          config.kind === 'minimax' &&
          (Math.min(info.width, info.height) < 128 ||
            Math.max(info.width, info.height) > 8192 ||
            Math.max(info.width, info.height) > 4 * Math.min(info.width, info.height))
        )
          throw failure('miniRef')
        total += info.bytes
      }
      if (total > 32 * 1024 * 1024) throw failure('imageRefSize')
      const prompt = direction(p, item.target, refs, c.extra)
      if (prompt.length > 32000) throw failure('imageLong')
      return { project: c.id, uid: crypto.randomUUID(), target: item.target, prompt, refs, aspect: p.aspect }
    })
    for (const job of batch) insert(c.id, job, config.model ?? 'ComfyUI')
    return () => {
      for (const job of batch) schedule(job, config)
    }
  }
  async function execute(raw) {
    const parsed = input.safeParse(raw)
    if (!parsed.success)
      return { error: raw.op === 'paint' ? 'imageConfig' : raw.op === 'film' ? 'clipConfig' : 'invalid' }
    const c = parsed.data
    try {
      if (c.op === 'checkpoints') {
        try {
          return { names: await checkpoints(c.base, AbortSignal.any([lifetime, AbortSignal.timeout(10000)])) }
        } catch (error) {
          return { error: error instanceof HarnessError ? error.message : 'imageNetwork' }
        }
      }
      let miniKey
      if (c.op === 'album' || c.provider?.kind === 'minimax' || c.op === 'resumeClip') {
        miniKey = await resolveMini()
        settings.miniKeyed = Boolean(miniKey)
      }
      if (c.provider?.kind === 'minimax') {
        if (!miniKey) throw failure('miniKey')
        c.provider.key = miniKey
      }
      if (c.op === 'album') return album(c.id)
      if (c.op === 'stopImage') {
        const changed = db
          .prepare(
            `UPDATE pictures SET state='cancelled',error=CASE WHEN state='running' THEN 'imageUnknown' END
          WHERE owner=? AND project=? AND uid=? AND ${pending}`,
          )
          .run(owner, c.id, c.uid)
        if (changed.changes) jobs.get(c.uid)?.controller.abort()
        return album(c.id)
      }
      const upload = c.op === 'upload' ? await raster(Buffer.from(c.bytes, 'base64')) : null
      lifetime.throwIfAborted()
      const start = transaction(() => {
        const row = store.execute({ op: 'read', id: c.id })
        if (row.version !== c.version) throw failure('conflict')
        const rows = album(c.id).pictures
        if (clipCommands.some((cmd) => cmd.shape.op.value === c.op))
          return videos.execute(c, row.data, rows, miniKey)
        if (c.op === 'paint') return paint(c, row.data, rows)
        if (c.op === 'upload') {
          if (!subject(row.data, c.target)) throw failure('conflict')
          if (rows.some((x) => x.target === c.target && ['queued', 'running'].includes(x.state)))
            throw failure('imageBusy')
          const key = crypto.randomUUID()
          insert(c.id, { uid: key, target: c.target, prompt: '', refs: [] }, 'upload')
          complete(key, upload)
          return
        }
        const item = rows.find((x) => x.uid === c.uid)
        if (!item) throw failure('conflict')
        if (c.op === 'discardImage') {
          if (
            item.pinned ||
            db
              .prepare(
                "SELECT 1 FROM clips WHERE owner=? AND project=? AND source=? AND state IN ('queued','running')",
              )
              .get(owner, c.id, c.uid) ||
            ['queued', 'running'].includes(item.state) ||
            rows.some((x) => ['queued', 'running'].includes(x.state) && x.refs.some((r) => r.picture === c.uid))
          )
            throw failure('imageUsed')
          db.prepare('DELETE FROM pictures WHERE owner=? AND uid=?').run(owner, c.uid)
          return
        }
        if (
          item.state !== 'ready' ||
          (rows.find((x) => x.target === item.target && x.pinned)?.uid ?? null) !== c.previous
        )
          throw failure('conflict')
        db.prepare('UPDATE pictures SET pinned=0 WHERE owner=? AND project=? AND target=?').run(
          owner,
          c.id,
          item.target,
        )
        if (!item.pinned) db.prepare('UPDATE pictures SET pinned=1 WHERE owner=? AND uid=?').run(owner, c.uid)
      })
      start?.()
      return album(c.id)
    } catch (error) {
      if (error instanceof HarnessError) return { error: error.message }
      throw error
    }
  }
  return {
    execute,
    image,
    stream: videos.stream,
    drain: () => Promise.all([tail, videos.drain()]),
    prune(id, p) {
      videos.prune(id, p)
      if (!p) {
        for (const job of jobs.values()) if (job.project === id) job.controller.abort()
        return
      }
      const removed = db
        .prepare('SELECT uid,target FROM pictures WHERE owner=? AND project=?')
        .all(owner, id)
        .filter((row) => !p || !subject(p, row.target))
      for (const item of removed) {
        jobs.get(item.uid)?.controller.abort()
        db.prepare('DELETE FROM pictures WHERE owner=? AND uid=?').run(owner, item.uid)
      }
    },
  }
}
