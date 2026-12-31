/** Image transports. Credentials stay in memory and never follow redirects. */
import { setTimeout as sleep } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { workflows } from './model.mjs'

const sharp = createRequire(new URL('../apps/web/package.json', import.meta.url))('sharp')
const limit = 16 * 1024 * 1024
const nodeId = z.string().regex(/^\d+$/)
const label = z.string().trim().min(1).max(256)
const address = z
  .string()
  .max(500)
  .refine((s) => {
    try {
      const u = new URL(s)
      return !u.username && !u.password && !u.search && !u.hash
    } catch {
      return false
    }
  })
  .transform((s) => s.replace(/\/+$/, ''))
const loopback = (u) => ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
/** HTTP endpoints on the studio host. */
export const local = address.refine((s) => s.startsWith('http://') && loopback(new URL(s)))
/** Volcengine Ark endpoint for the host's ARK_API_KEY. */
export const arkBase = 'https://ark.cn-beijing.volces.com/api/v3'
/** Fixed origin for the shared MiniMax China credential. */
export const miniBase = 'https://api.minimax.cn'

/** Validate untrusted controls before admitting the batch. */
export const provider = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('minimax'),
    model: z.enum(['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed']),
  }),
  z.strictObject({
    kind: z.literal('seedream'),
    base: z.union([z.literal(arkBase), local]),
    model: label,
    key: z.string().trim().max(4096),
    size: z.enum(['project', '1K', '1.5K', '2K']),
  }),
  z.strictObject({
    kind: z.literal('cloud'),
    base: address.refine((s) => s.startsWith('https://') || (s.startsWith('http://') && loopback(new URL(s)))),
    model: label,
    key: z.string().trim().max(4096),
    size: z.enum(['project', 'auto', '1024x1024', '1536x1024', '1024x1536']),
  }),
  z.strictObject({ kind: z.literal('basic'), base: local, checkpoint: label }),
  z.strictObject({
    kind: z.literal('comfy'),
    base: local,
    graph: z.record(
      nodeId,
      z.object({ class_type: label, inputs: z.record(z.string(), z.unknown()) }).passthrough(),
    ),
    positive: nodeId,
    output: nodeId,
    inputs: z.array(nodeId).max(16),
  }),
])

/** @param {string} key Studio error label.
 * @returns Safe failure for persisted jobs.
 */
export function failure(key) {
  return new HarnessError(key, (key.startsWith('clip') ? 'DRAMA_VIDEO_' : 'DRAMA_IMAGE_') + key.toUpperCase())
}

/** @param {Uint8Array} bytes Untrusted uploaded or generated content.
 * @returns Sanitized, oriented raster and thumbnail.
 */
export async function raster(bytes) {
  if (!bytes?.length || bytes.length > limit) throw failure('imageSize')
  try {
    const image = sharp(bytes, { limitInputPixels: 24000000, failOn: 'error' })
    const info = await image.metadata()
    if (!['png', 'jpeg', 'webp'].includes(info.format) || info.pages > 1) throw new TypeError()
    const { data, info: dimensions } = await image.rotate().png().toBuffer({ resolveWithObject: true })
    if (data.length > limit) throw failure('imageSize')
    const thumb = await sharp(data)
      .resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer()
    return { data, thumb, width: dimensions.width, height: dimensions.height }
  } catch (error) {
    if (error instanceof HarnessError) throw error
    throw failure('imageInvalid')
  }
}

/** @param {string} url Validated provider endpoint.
 * @param {AbortSignal} signal Request lifetime.
 * @param {object} init Fetch options.
 * @param {boolean} binary Return bytes instead of JSON.
 * @returns Bounded provider response.
 */
export async function request(url, signal, init = {}, binary = false) {
  const response = await fetch(url, { ...init, signal, redirect: 'error' })
  const mini = String(url).startsWith(miniBase + '/')
  if (!response.ok && !mini) {
    await response.body?.cancel()
    throw failure(
      [401, 403].includes(response.status) ? 'imageAuth' : response.status === 429 ? 'imageRate' : 'imageRejected',
    )
  }
  if (!response.ok && [401, 402, 403, 429].includes(response.status)) {
    await response.body?.cancel()
    throw failure('miniAccess')
  }
  if (!response.body) throw failure('imageInvalid')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    if ((size += chunk.length) > limit * 1.5) throw failure('imageSize')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  if (binary) return bytes
  let payload
  try {
    payload = JSON.parse(bytes.toString())
  } catch {
    throw failure(response.ok ? 'imageInvalid' : 'imageRejected')
  }
  if (mini) {
    const error = payload?.error ?? payload?.data?.[0]?.error ?? payload?.base_resp
    const code = String(error?.code ?? error?.status_code ?? '')
    if (['1008', '2056', '2067', '2068'].includes(code) || /\((1008|2056|2067|2068)\)/.test(error?.message))
      throw failure('miniAccess')
    if (!response.ok || payload?.error || payload?.base_resp?.status_code) throw failure('imageRejected')
  }
  return payload
}

/** @param {object} data JSON payload.
 * @returns POST request options.
 */
export const post = (data) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(data),
})

/** @param {string} base Loopback server.
 * @param {AbortSignal} signal Connection deadline.
 * @returns Local checkpoint names for the basic text workflow.
 */
export async function checkpoints(base, signal) {
  const url = local.safeParse(base)
  if (!url.success) throw failure('imageConfig')
  const info = await request(url.data + '/object_info/CheckpointLoaderSimple', signal)
  const names = info?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0]
  if (!Array.isArray(names) || !names.length || !names.every((x) => typeof x === 'string'))
    throw failure('imageCheckpoint')
  return names
}

const arkSizes = {
  '1:1': '2048x2048',
  '9:16': '1440x2560',
  '16:9': '2560x1440',
  '3:4': '1728x2304',
  '4:3': '2304x1728',
}
async function seedream(config, job, images, signal) {
  const body = {
    model: config.model,
    prompt: job.prompt,
    response_format: 'b64_json',
    size: config.size === 'project' ? arkSizes[job.aspect] : config.size,
  }
  const references = images.map((bytes) => 'data:image/png;base64,' + Buffer.from(bytes).toString('base64'))
  if (references.length) body.image = references.length === 1 ? references[0] : references
  const init = post(body)
  init.headers.authorization = 'Bearer ' + config.key
  const response = await request(config.base + '/images/generations', signal, init)
  const item = response?.data?.[0]
  if (response?.error || item?.error) throw failure('imageRejected')
  if (typeof item?.b64_json !== 'string') throw failure('imageInvalid')
  return Buffer.from(item.b64_json, 'base64')
}

async function cloud(config, job, images, signal) {
  const mini = config.kind === 'minimax'
  const base = mini ? miniBase + '/v1' : config.base
  const size =
    config.size === 'project'
      ? ({ '9:16': '1024x1536', '3:4': '1024x1536', '1:1': '1024x1024' }[job.aspect] ?? '1536x1024')
      : config.size
  const args = { model: config.model, prompt: job.prompt, size: mini ? arkSizes[job.aspect] : size }
  if (mini) args.response_format = 'b64_json'
  let init = post(args)
  if (images.length) {
    const form = new FormData()
    for (const [key, value] of Object.entries(args)) form.set(key, value)
    images.forEach((bytes, i) =>
      form.append('image[]', new Blob([bytes], { type: 'image/png' }), 'ref-' + i + '.png'),
    )
    init = { method: 'POST', headers: {}, body: form }
  }
  init.headers.authorization = 'Bearer ' + config.key
  const payload = await request(base + '/images/' + (images.length ? 'edits' : 'generations'), signal, init)
  const result = payload?.data?.[0]
  if (typeof result?.b64_json === 'string') return Buffer.from(result.b64_json, 'base64')
  if (!mini && typeof result?.url === 'string') {
    const link = new URL(result.url)
    if (link.origin !== new URL(config.base).origin) throw failure('imageOrigin')
    return request(link, signal, {}, true)
  }
  throw failure('imageInvalid')
}

/** @param {object} config Parsed connection settings.
 * @param {number} count Number of required image inputs.
 * @returns Whether all configured inputs lead to the chosen output node.
 */
export function connected(config, count) {
  if (config.kind === 'basic') return count === 0
  if (config.kind === 'seedream') return count <= 10
  if (config.kind === 'cloud' || config.kind === 'minimax') return count <= 16
  const { graph, positive, output, inputs } = config
  const visited = new Set()
  const todo = [output]
  while (todo.length) {
    const id = todo.pop()
    if (visited.has(id) || !graph[id]) continue
    visited.add(id)
    for (const edge of Object.values(graph[id].inputs)) {
      if (Array.isArray(edge) && edge.length === 2 && typeof edge[0] === 'string' && Number.isInteger(edge[1]))
        todo.push(edge[0])
    }
  }
  const imageNodes = [...visited].filter((id) => graph[id].class_type === 'LoadImage')
  return (
    visited.has(positive) &&
    graph[positive].class_type === 'CLIPTextEncode' &&
    typeof graph[positive].inputs.text === 'string' &&
    (config.kind === 'motion' ? ['SaveVideo', 'VHS_VideoCombine'] : ['SaveImage', 'PreviewImage']).includes(
      graph[output]?.class_type,
    ) &&
    inputs.length === count &&
    imageNodes.length === count &&
    new Set(inputs).size === count &&
    inputs.every((id) => imageNodes.includes(id))
  )
}

function basic(config, aspect) {
  const [width, height] = {
    '9:16': [576, 1024],
    '16:9': [1024, 576],
    '1:1': [768, 768],
    '3:4': [672, 896],
    '4:3': [896, 672],
  }[aspect]
  const node = (class_type, inputs) => ({ class_type, inputs })
  return {
    base: config.base,
    positive: '6',
    output: '9',
    inputs: [],
    graph: {
      4: node('CheckpointLoaderSimple', { ckpt_name: config.checkpoint }),
      5: node('EmptyLatentImage', { width, height, batch_size: 1 }),
      6: node('CLIPTextEncode', { text: '', clip: ['4', 1] }),
      7: node('CLIPTextEncode', { text: 'blurry, watermark, text', clip: ['4', 1] }),
      3: node('KSampler', {
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
        seed: crypto.getRandomValues(new Uint32Array(1))[0],
        steps: 24,
        cfg: 6,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
      }),
      8: node('VAEDecode', { samples: ['3', 0], vae: ['4', 2] }),
      9: node('SaveImage', { images: ['8', 0], filename_prefix: 'Yingxu' }),
    },
  }
}

/** @param {object} config Validated workflow and input mapping.
 * @param {object} job Prompt snapshot.
 * @param {Uint8Array[]} images Ordered references.
 * @param {AbortSignal} signal Request lifetime.
 * @returns ComfyUI prompt id.
 */
export async function submitWorkflow(config, job, images, signal) {
  const { graph, positive, inputs, base } = config
  const [body] = workflows(graph, positive, [job])
  for (const [i, bytes] of images.entries()) {
    const form = new FormData()
    form.set('image', new Blob([bytes], { type: 'image/png' }), crypto.randomUUID() + '.png')
    form.set('type', 'input')
    const saved = await request(base + '/upload/image', signal, { method: 'POST', body: form })
    if (!saved?.name || typeof saved.name !== 'string') throw failure('imageInvalid')
    body.prompt[inputs[i]].inputs.image = [saved.subfolder, saved.name].filter(Boolean).join('/')
  }
  const ack = await request(base + '/prompt', signal, post(body))
  if (typeof ack?.prompt_id !== 'string' || !ack.prompt_id) throw failure('imageRejected')
  return ack.prompt_id
}

/** @param {object} config Output node and server address.
 * @param {string} remote Prompt id.
 * @param {AbortSignal} signal Poll lifetime.
 * @returns Local view URL of the selected output.
 */
export async function workflowResult({ base, output, kind }, remote, signal) {
  for (;;) {
    const history = await request(base + '/history/' + encodeURIComponent(remote), signal)
    const entry = history?.[remote]
    if (entry) {
      if (entry.status?.status_str === 'error') throw failure('imageWorkflow')
      const result = entry.outputs?.[output]
      const file =
        kind === 'motion'
          ? ['videos', 'gifs', 'images']
              .flatMap((key) => result?.[key] ?? [])
              .find((f) => /\.(mp4|webm)$/i.test(f?.filename))
          : result?.images?.[0]
      if (!file?.filename) throw failure(kind === 'motion' ? 'clipOutput' : 'imageOutput')
      const params = new URLSearchParams({
        filename: file.filename,
        subfolder: file.subfolder || '',
        type: file.type || 'output',
      })
      return base + '/view?' + params
    }
    await sleep(1250, undefined, { signal })
  }
}

async function comfy(config, job, images, signal, onSubmitted) {
  const remote = await submitWorkflow(config, job, images, signal)
  onSubmitted(remote)
  return request(await workflowResult(config, remote, signal), signal, {}, true)
}

/** @param {object} config Provider settings.
 * @param {object} job Immutable input snapshot.
 * @param {Uint8Array[]} images Ordered reference PNGs.
 * @param {AbortSignal} signal Deadline and cancellation.
 * @param {Function} onSubmitted Save ComfyUI queue identifier.
 * @returns Validated picture and thumbnail.
 */
export async function generate(config, job, images, signal, onSubmitted) {
  const invoke = { seedream, cloud, minimax: cloud, comfy, basic: comfy }[config.kind]
  const bytes = await invoke(
    config.kind === 'basic' ? basic(config, job.aspect) : config,
    job,
    images,
    signal,
    onSubmitted,
  )
  return raster(bytes)
}
