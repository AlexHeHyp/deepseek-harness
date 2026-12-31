/** Authenticated local studio mounted on the Web profile. */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { repository } from './store.mjs'
import { draft, draftModels } from './assistant.mjs'
import { videoBytes } from './video-api.mjs'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { production } from './production.mjs'
import { gallery } from './gallery.mjs'

/** Web and model services supplied by dsh. */
export const inject = ['webServer', 'agentDefaultModel', 'llm', 'credentials']

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/studio.css', ['studio.css', 'text/css']],
  ['/studio.js', ['studio.js', 'text/javascript']],
  ['/model.mjs', ['model.mjs', 'text/javascript']],
  ['/pictures.mjs', ['pictures.mjs', 'text/javascript']],
  ['/video.js', ['video.js', 'text/javascript']],
  ['/video.css', ['video.css', 'text/css']],
  ['/motion.mjs', ['motion.mjs', 'text/javascript']],
  ['/finish.js', ['finish.js', 'text/javascript']],
  ['/finish.css', ['finish.css', 'text/css']],
  ['/timeline.mjs', ['timeline.mjs', 'text/javascript']],
  ['/art.js', ['art.js', 'text/javascript']],
  ['/art.css', ['art.css', 'text/css']],
  ['/zh.mjs', ['zh.mjs', 'text/javascript']],
  ['/cover.svg', ['cover.svg', 'image/svg+xml']],
])
const status = { invalid: 400, conflict: 409, model: 502, output: 502, duplicate: 422 }

/** @param {object} ctx Cordis plugin scope. */
export function apply(ctx) {
  const root = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'drama-workbench')
  mkdirSync(root, { recursive: true })
  const db = new DatabaseSync(join(root, 'studio.sqlite'))
  const lifetime = new AbortController()
  const active = new Set()
  const owner = 'personal'
  const store = repository(db, owner)
  const resolveMini = async () => (await ctx.credentials.resolve('MINIMAX_CN_API_KEY'))?.value
  const post = production(db, owner, store, lifetime.signal, resolveMini)
  const media = gallery(db, owner, store, lifetime.signal, undefined, resolveMini)
  ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.allSettled(active)
    await Promise.allSettled([post.drain(), media.drain()])
    db.close()
  })
  for (const path of [
    ...files.keys(),
    '/studio-api',
    '/studio-picture',
    '/studio-video',
    '/studio-master',
    '/studio-sound',
  ]) {
    ctx.effect(() =>
      ctx.webServer.register({
        kind: 'exact',
        path,
        auth: 'required',
        async handler(req, res, peer) {
          res.setHeader('Cache-Control', 'no-store')
          res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          )
          const reply = (code, data) => {
            if (res.destroyed) return
            res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify(data))
          }
          if (peer?.principal.kind !== 'owner') return reply(403, { error: 'login' })
          try {
            if (path === '/studio-sound') {
              const params = new URL(req.url, 'http://localhost').searchParams
              if (req.method === 'GET') {
                const data = post.sound(params.get('uid'), params.get('id'))
                if (!data) return reply(404, { error: 'soundMissing' })
                res.writeHead(200, {
                  'Content-Type': 'audio/mpeg',
                  'Content-Length': data.length,
                  'X-Content-Type-Options': 'nosniff',
                })
                res.end(data)
                return
              }
              if (
                req.method !== 'POST' ||
                req.headers['x-studio'] !== '1' ||
                req.headers['sec-fetch-site'] === 'cross-site' ||
                req.headers['content-type'] !== 'application/octet-stream'
              )
                return reply(403, { error: 'login' })
              const size = Number(req.headers['content-length'])
              if (!Number.isSafeInteger(size) || size < 1 || size > 50 * 1024 * 1024)
                return reply(413, { error: 'soundSize' })
              const task = videoBytes(req).then((data) =>
                post.execute(
                  {
                    op: 'postImport',
                    id: params.get('id'),
                    name: params.get('name'),
                    kind: params.get('kind'),
                    version: Number(params.get('version')),
                    revision: Number(params.get('revision')),
                    data,
                  },
                  AbortSignal.any([lifetime.signal, AbortSignal.timeout(120000)]),
                ),
              )
              active.add(task)
              try {
                const result = await task
                reply(result.error ? 422 : 200, result)
              } finally {
                active.delete(task)
              }
              return
            }
            if (path === '/studio-video' || path === '/studio-master') {
              const params = new URL(req.url, 'http://localhost').searchParams
              if (req.method === 'GET' || req.method === 'HEAD') {
                if (path === '/studio-master' && params.has('srt')) {
                  const text = post.srt(params.get('id'))
                  if (text == null) return reply(404, { error: 'postEmpty' })
                  res.writeHead(200, {
                    'Content-Type': 'text/plain; charset=utf-8',
                    'X-Content-Type-Options': 'nosniff',
                  })
                  res.end(text)
                  return
                }
                const task = media.stream(req, res, params.get('id'), path === '/studio-master')
                active.add(task)
                try {
                  await task
                } finally {
                  active.delete(task)
                }
                return
              }
              if (
                path === '/studio-master' ||
                req.method !== 'POST' ||
                req.headers['x-studio'] !== '1' ||
                req.headers['sec-fetch-site'] === 'cross-site' ||
                req.headers['content-type'] !== 'application/octet-stream'
              )
                return reply(403, { error: 'login' })
              if (Number(req.headers['content-length']) > 128 * 1024 * 1024)
                return reply(413, { error: 'clipSize' })
              const task = videoBytes(req).then((bytes) =>
                media.execute({
                  op: 'importClip',
                  id: params.get('id'),
                  target: params.get('target'),
                  version: Number(params.get('version')),
                  bytes,
                }),
              )
              active.add(task)
              try {
                const result = await task
                reply(result.error ? 422 : 200, result)
              } finally {
                active.delete(task)
              }
              return
            }
            if (path === '/studio-picture') {
              const params = new URL(req.url, 'http://localhost').searchParams
              const bytes = media.image(params.get('id'), params.has('small'))
              if (!bytes) return reply(404, { error: 'imageMissing' })
              res.setHeader('Content-Type', params.has('small') ? 'image/webp' : 'image/png')
              res.setHeader('X-Content-Type-Options', 'nosniff')
              res.end(bytes)
              return
            }
            if (files.has(path)) {
              const [file, mime] = files.get(path)
              res.setHeader('Content-Type', mime + '; charset=utf-8')
              res.end(readFileSync(new URL(file, import.meta.url)))
              return
            }
            if (
              req.method !== 'POST' ||
              req.headers['content-type'] !== 'application/json' ||
              req.headers['x-studio'] !== '1' ||
              req.headers['sec-fetch-site'] === 'cross-site'
            ) {
              return reply(403, { error: 'login' })
            }
            const chunks = []
            let size = 0
            for await (const chunk of req) {
              if ((size += chunk.length) > 8 * 1024 * 1024) return reply(413, { error: 'size' })
              chunks.push(chunk)
            }
            let body
            try {
              body = JSON.parse(Buffer.concat(chunks).toString())
            } catch {
              return reply(400, { error: 'invalid' })
            }
            if (lifetime.signal.aborted) return reply(503, { error: 'offline' })
            const connection = new AbortController()
            res.once('close', () => connection.abort())
            let result
            const finish = typeof body?.op === 'string' && body.op.startsWith('post')
            if (
              finish ||
              [
                'draft',
                'checkpoints',
                'paint',
                'choose',
                'album',
                'upload',
                'stopImage',
                'discardImage',
                'film',
                'deleteClip',
                'pickClip',
                'stopClip',
                'resumeClip',
              ].includes(body?.op)
            ) {
              const signal = AbortSignal.any([lifetime.signal, connection.signal, AbortSignal.timeout(150000)])
              const pending = finish
                ? post.execute(body, signal)
                : body.op === 'draft'
                  ? draft(ctx, store, body, signal)
                  : media.execute(body)
              active.add(pending)
              try {
                result = await pending
              } finally {
                active.delete(pending)
              }
            } else {
              result = store.execute(body)
              if (result.data && body.op === 'save') {
                media.prune(result.id, result.data)
                post.prune(result.id, result.data)
              }
              if (result.deleted) {
                media.prune(body.id)
                post.prune(body.id)
              }
            }
            if (result.projects) {
              result.models = await draftModels(ctx)
              result.model = result.models[0].model
            }
            reply(status[result.error] ?? (result.error ? 422 : 200), result)
          } catch (error) {
            if (error instanceof HarnessError && error.message === 'clipSize')
              return reply(413, { error: 'clipSize' })
            if (error.name === 'TimeoutError') return reply(504, { error: 'model' })
            console.error('Drama studio:', error.name, error.code)
            reply(500, { error: 'offline' })
          }
        },
      }),
    )
  }
}
