/** Versioned video takes, serial dispatch and seekable owner-only playback. */
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { failure } from './providers.mjs'
import { subject } from './pictures.mjs'
import { fitsFrame, motionPrompt } from './motion.mjs'
import { authorize, container, renderClip, videoEngine } from './video-api.mjs'

const uid = z.uuid()
const target = z
  .string()
  .max(100)
  .refine((s) => {
    const [kind, episode, shot, ...rest] = s.split('/')
    return kind === 'shots' && !rest.length && uid.safeParse(episode).success && uid.safeParse(shot).success
  })
const project = { id: uid, version: z.int().positive() }
const item = { ...project, uid }
/** Commands admitted through the same project revision check as image actions. */
export const clipCommands = [
  z.strictObject({
    op: z.literal('film'),
    ...project,
    provider: videoEngine,
    extra: z.string().max(2000),
    items: z
      .array(z.strictObject({ target, source: uid, seconds: z.int().min(4).max(15).nullable() }))
      .min(1)
      .max(100),
  }),
  z.strictObject({ op: z.literal('pickClip'), ...item, previous: uid.nullable() }),
  z.strictObject({ op: z.literal('stopClip'), ...item }),
  z.strictObject({ op: z.literal('deleteClip'), ...item }),
  z.strictObject({ op: z.literal('resumeClip'), ...item, key: z.string().trim().max(4096) }),
  z.strictObject({ op: z.literal('importClip'), ...project, target, bytes: z.instanceof(Buffer) }),
]
const active = "state IN ('queued','running')"
const partSize = 1024 * 1024
const errors = {
  imageAuth: 'clipKey',
  imageRate: 'clipRate',
  imageInvalid: 'clipInvalid',
  imageRejected: 'clipRejected',
  imageWorkflow: 'clipWorkflow',
}

/** @param {object} env Database, namespace, transaction and picture access.
 * @returns Clip operations, streaming and lifecycle hooks.
 */
export function clips({ db, owner, lifetime, transaction, image, videoBase }) {
  const jobs = new Map()
  let tail = Promise.resolve()
  db.prepare(`UPDATE clips SET state='failed',error='clipInterrupted' WHERE owner=? AND ${active}`).run(owner)
  function list(id) {
    return db
      .prepare(
        'SELECT uid,target,source,created,kind,provider,prompt,seconds,resolution,aspect,state,remote,error,pinned,mime,bytes FROM clips WHERE owner=? AND project=? ORDER BY rowid DESC',
      )
      .all(owner, id)
  }
  function insert(job) {
    db.prepare(
      `INSERT INTO clips(owner,project,uid,target,created,kind,provider,base,output,source,prompt,seconds,resolution,aspect,state)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued')`,
    ).run(
      owner,
      job.project,
      job.uid,
      job.target,
      Date.now(),
      job.kind,
      job.provider,
      job.base ?? null,
      job.output ?? null,
      job.source ?? null,
      job.prompt,
      job.seconds ?? null,
      job.resolution ?? null,
      job.aspect ?? null,
    )
  }
  function complete(key, bytes) {
    const mime = container(bytes)
    const result = db
      .prepare(`UPDATE clips SET state='ready',mime=?,bytes=? WHERE owner=? AND uid=? AND ${active}`)
      .run(mime, bytes.length, owner, key)
    if (!result.changes) return
    const put = db.prepare('INSERT INTO clip_parts VALUES(?,?,?)')
    for (let i = 0; i < bytes.length; i += partSize) put.run(key, i / partSize, bytes.subarray(i, i + partSize))
  }
  function schedule(job, config) {
    const controller = new AbortController()
    jobs.set(job.uid, { controller, project: job.project })
    tail = tail
      .then(async () => {
        const args = [owner, job.uid]
        if (
          !db.prepare("UPDATE clips SET state='running' WHERE owner=? AND uid=? AND state='queued'").run(...args)
            .changes
        )
          return
        const signal = AbortSignal.any([controller.signal, lifetime, AbortSignal.timeout(3600000)])
        try {
          signal.throwIfAborted()
          const frame = job.remote ? null : image(job.source)
          if (!job.remote && !frame) throw failure('clipFrame')
          const bytes = await renderClip(config, job, frame, signal, (id) => {
            db.prepare('UPDATE clips SET remote=? WHERE owner=? AND uid=?').run(id, ...args)
          })
          signal.throwIfAborted()
          transaction(() => complete(job.uid, bytes))
        } catch (error) {
          const reason = lifetime.aborted
            ? 'clipInterrupted'
            : signal.aborted
              ? 'clipStopped'
              : error instanceof HarnessError
                ? (errors[error.message] ?? error.message)
                : error.code?.startsWith('ERR_SQLITE')
                  ? 'clipStorage'
                  : 'clipNetwork'
          db.prepare("UPDATE clips SET state='failed',error=? WHERE owner=? AND uid=? AND state='running'").run(
            reason,
            ...args,
          )
        }
      })
      .catch((error) => console.error('Studio video storage failed', error.name, error.code))
      .finally(() => {
        if (jobs.get(job.uid)?.controller === controller) jobs.delete(job.uid)
      })
  }
  function busy(id, key) {
    return db
      .prepare(`SELECT 1 FROM clips WHERE owner=? AND project=? AND target=? AND ${active}`)
      .get(owner, id, key)
  }
  function execute(c, p, pictures, miniKey) {
    if (c.op === 'film') {
      if (c.provider.kind === 'seedance' && c.provider.base !== videoBase) throw failure('clipConfig')
      const config = authorize(c.provider)
      const cloud = config.kind !== 'motion'
      const mini = config.kind === 'minimax'
      const batch = c.items.map((item) => {
        const shot = subject(p, item.target)
        const frame = pictures.find(
          (r) => r.target === item.target && r.uid === item.source && r.pinned && r.state === 'ready',
        )
        if (!shot || !frame) throw failure('clipFrame')
        if (cloud && !fitsFrame(frame, mini)) throw failure(mini ? 'miniDimensions' : 'clipDimensions')
        if (cloud !== Boolean(item.seconds)) throw failure('clipConfig')
        if (busy(c.id, item.target)) throw failure('clipBusy')
        const prompt = motionPrompt(p, shot, c.extra)
        if (prompt.length > 12000) throw failure('clipLong')
        const job = {
          ...item,
          project: c.id,
          uid: crypto.randomUUID(),
          kind: config.kind,
          base: config.base,
          output: config.output,
          provider: config.model ?? 'ComfyUI',
          aspect: cloud ? p.aspect : null,
          resolution: config.resolution,
          prompt,
        }
        insert(job)
        return job
      })
      return () => {
        for (const job of batch) schedule(job, config)
      }
    }
    if (c.op === 'importClip') {
      if (!subject(p, c.target)) throw failure('conflict')
      if (busy(c.id, c.target)) throw failure('clipBusy')
      const key = crypto.randomUUID()
      insert({ project: c.id, uid: key, target: c.target, kind: 'upload', provider: 'upload', prompt: '' })
      complete(key, c.bytes)
      return
    }
    const job = db.prepare('SELECT * FROM clips WHERE owner=? AND project=? AND uid=?').get(owner, c.id, c.uid)
    if (!job) throw failure('conflict')
    const args = [owner, c.uid]
    const pending = ['queued', 'running'].includes(job.state)
    if (c.op === 'stopClip') {
      if (!pending) throw failure('conflict')
      db.prepare("UPDATE clips SET state='cancelled',error=? WHERE owner=? AND uid=?").run(
        job.state === 'running' ? 'clipStopped' : null,
        ...args,
      )
      return () => jobs.get(c.uid)?.controller.abort()
    }
    if (c.op === 'resumeClip') {
      if (!job.remote || pending || job.state === 'ready' || busy(c.id, job.target)) throw failure('clipBusy')
      if (job.kind === 'seedance' && job.base !== videoBase) throw failure('clipConfig')
      const config = authorize({
        kind: job.kind,
        base: job.base,
        output: job.output,
        key: job.kind === 'minimax' ? miniKey : c.key,
      })
      db.prepare("UPDATE clips SET state='queued',error=NULL WHERE owner=? AND uid=?").run(...args)
      return () => schedule(job, config)
    }
    if (c.op === 'deleteClip') {
      if (pending || job.pinned) throw failure('clipUsed')
      db.prepare('DELETE FROM clips WHERE owner=? AND uid=?').run(...args)
      return
    }
    const group = [owner, c.id, job.target]
    const selected = db
      .prepare('SELECT uid FROM clips WHERE owner=? AND project=? AND target=? AND pinned=1')
      .get(...group)
    if (c.op !== 'pickClip' || job.state !== 'ready' || (selected?.uid ?? null) !== c.previous)
      throw failure('conflict')
    db.prepare('UPDATE clips SET pinned=0 WHERE owner=? AND project=? AND target=?').run(...group)
    if (!job.pinned) db.prepare('UPDATE clips SET pinned=1 WHERE owner=? AND uid=?').run(...args)
  }
  function prune(id, p) {
    if (!p) {
      for (const job of jobs.values()) if (job.project === id) job.controller.abort()
      return
    }
    for (const row of db.prepare('SELECT target,uid FROM clips WHERE owner=? AND project=?').all(owner, id)) {
      if (subject(p, row.target)) continue
      jobs.get(row.uid)?.controller.abort()
      db.prepare('DELETE FROM clips WHERE owner=? AND uid=?').run(owner, row.uid)
    }
  }
  async function stream(req, res, key, master = false) {
    const row = db
      .prepare(
        'SELECT bytes,mime FROM ' + (master ? 'masters' : 'clips') + " WHERE owner=? AND uid=? AND state='ready'",
      )
      .get(owner, key)
    if (!row) {
      res.writeHead(404)
      res.end()
      return
    }
    const size = row.bytes
    let start = 0,
      end = size - 1
    const range = req.headers.range
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range)
      if (match) {
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
        if (match[1] && match[2]) end = Math.min(end, Number(match[2]))
      }
      if (!match || start > end) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + size })
        res.end()
        return
      }
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': row.mime,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'X-Content-Type-Options': 'nosniff',
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    const read = db.prepare('SELECT data FROM ' + (master ? 'master_parts' : 'clip_parts') + ' WHERE uid=? AND n=?')
    function* parts() {
      for (let i = Math.floor(start / partSize); i <= Math.floor(end / partSize); i++) {
        const part = read.get(key, i)
        if (!part) throw failure('clipStorage')
        yield part.data.subarray(Math.max(0, start - i * partSize), end + 1 - i * partSize)
      }
    }
    try {
      await pipeline(Readable.from(parts(), { objectMode: false }), res)
    } catch (error) {
      if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE')
        console.error('Studio video playback failed', error.name, error.code)
    }
  }
  return { execute, prune, list, stream, drain: () => tail }
}
