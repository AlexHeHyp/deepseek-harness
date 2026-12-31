/** Seedance and local workflow submission, polling and bounded downloads. */
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import {
  arkBase,
  miniBase,
  local,
  request,
  post,
  connected,
  failure,
  submitWorkflow,
  workflowResult,
} from './providers.mjs'

const node = z.string().regex(/^\d+$/)
const label = z.string().trim().min(1).max(256)
const key = z.string().trim().max(4096)
/** Video request settings. Only a loopback test server can replace Ark. */
export const videoEngine = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('minimax'),
    model: z.literal('MiniMax-H3'),
    resolution: z.enum(['768P', '2K']),
  }),
  z.strictObject({
    kind: z.literal('seedance'),
    base: z.union([z.literal(arkBase), local]),
    model: label,
    key,
    resolution: z.enum(['480p', '720p', '1080p']),
  }),
  z.strictObject({
    kind: z.literal('motion'),
    base: local,
    positive: node,
    output: node,
    inputs: z.array(node).length(1),
    graph: z.record(node, z.object({ class_type: label, inputs: z.record(z.string(), z.unknown()) }).passthrough()),
  }),
])

/** @param {object} config Fresh or resumed provider settings.
 * @returns Checked credentials or local workflow.
 */
export function authorize(config) {
  if (config.kind === 'motion') {
    if (config.graph && !connected(config, 1)) throw failure('clipMapping')
    return config
  }
  if (config.kind === 'minimax') {
    if (!config.key) throw failure('miniKey')
    return { ...config, base: miniBase }
  }
  const secret = config.key || (config.base === arkBase && process.env.ARK_API_KEY)
  if (!secret) throw failure('clipKey')
  return { ...config, key: secret }
}

/** @param {AsyncIterable} stream File stream.
 * @returns Size-bounded bytes for local persistence.
 */
export async function videoBytes(stream) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    if ((size += chunk.length) > 128 * 1024 * 1024) throw failure('clipSize')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** @param {Buffer} bytes Untrusted media.
 * @returns Detected video container for playback.
 */
export function container(bytes) {
  if (bytes.length > 128 * 1024 * 1024) throw failure('clipSize')
  if (bytes.length >= 32) {
    if (
      bytes.toString('ascii', 4, 8) === 'ftyp' &&
      bytes.includes('moov') &&
      bytes.includes('mdat') &&
      bytes.includes('vide')
    )
      return 'video/mp4'
    if (
      bytes.readUInt32BE() === 0x1a45dfa3 &&
      bytes.subarray(0, 128).includes('webm') &&
      (bytes.includes('V_VP') || bytes.includes('V_AV1'))
    )
      return 'video/webm'
  }
  throw failure('clipInvalid')
}

async function cloudVideo(config, job, frame, signal, submitted) {
  const mini = config.kind === 'minimax'
  const url = mini ? miniBase + '/v2/video_generation' : config.base + '/contents/generations/tasks'
  const queryUrl = mini ? miniBase + '/v2/query/video_generation' : url
  const headers = { authorization: 'Bearer ' + config.key }
  let id = job.remote
  if (!id) {
    const init = post({
      model: config.model,
      content: [
        { type: 'text', text: job.prompt },
        {
          type: 'image_url',
          image_url: { url: 'data:image/png;base64,' + Buffer.from(frame).toString('base64') },
          role: 'first_frame',
        },
      ],
      duration: job.seconds,
      ratio: job.aspect,
      resolution: config.resolution,
      generate_audio: false,
      ...(mini ? { response_format: 'flat' } : {}),
    })
    Object.assign(init.headers, headers)
    const ack = await request(url, signal, init)
    id = mini ? ack?.task_id : ack?.id
    if (!id || typeof id !== 'string') throw failure('clipRejected')
    submitted(id)
  }
  for (;;) {
    const payload = await request(queryUrl + '/' + encodeURIComponent(id), signal, { headers })
    const task = mini ? (payload?.task ?? payload) : payload
    if (task?.status === 'succeeded') {
      const link = mini ? task.content?.url : task.content?.video_url
      if (typeof link !== 'string' || !URL.canParse(link)) throw failure('clipOutput')
      const target = new URL(link)
      if (
        target.username ||
        target.password ||
        (mini || config.base === arkBase
          ? target.protocol !== 'https:'
          : target.origin !== new URL(config.base).origin)
      )
        throw failure('clipOutput')
      return target
    }
    if (!['queued', 'running'].includes(task?.status)) throw failure('clipRejected')
    await sleep(4000, undefined, { signal })
  }
}

/** @param {object} config Checked video service.
 * @param {object} job Immutable shot snapshot or a previous remote job.
 * @param {Uint8Array} frame Selected PNG for a fresh submission.
 * @param {AbortSignal} signal Local deadline.
 * @param {Function} submitted Persist the remote id before polling.
 * @returns Downloaded video bytes, without persisting signed URLs.
 */
export async function renderClip(config, job, frame, signal, submitted) {
  let url
  if (config.kind !== 'motion') url = await cloudVideo(config, job, frame, signal, submitted)
  else {
    const id = job.remote || (await submitWorkflow(config, job, [frame], signal))
    if (!job.remote) submitted(id)
    url = await workflowResult(config, id, signal)
  }
  const res = await fetch(url, { signal, redirect: 'error' })
  if (!res.ok || !res.body) {
    await res.body?.cancel()
    throw failure('clipDownload')
  }
  return videoBytes(res.body)
}
