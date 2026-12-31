/** Bounded local media processes and speech providers. */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-llm'

const win = process.platform === 'win32'
const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const script = Buffer.from(readFileSync(new URL('./speech.ps1', import.meta.url), 'utf8'), 'utf16le').toString(
  'base64',
)
const installed = join(
  process.env.LOCALAPPDATA || '',
  'Yingxu',
  'tools',
  'imageio_ffmpeg',
  'binaries',
  'ffmpeg-win-x86_64-v7.1.exe',
)
const binary = () => process.env.DSH_FFMPEG || (win && existsSync(installed) ? installed : 'ffmpeg')

/** @param {string} name Safe localized error key.
 * @returns Production failure without user text or credentials.
 */
export function problem(name) {
  return new HarnessError(name, 'STUDIO_' + name.toUpperCase())
}

function run(exe, args, { cwd, signal, input, reason, probe, limit = 64 * 1024 * 1024 }) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const env = Object.fromEntries(
      [
        'PATH',
        'SystemRoot',
        'WINDIR',
        'TEMP',
        'TMP',
        'USERPROFILE',
        'LOCALAPPDATA',
        'APPDATA',
        'HOME',
        'LANG',
        'ProgramData',
        'ProgramFiles',
        'PSModulePath',
      ]
        .filter((k) => process.env[k])
        .map((k) => [k, process.env[k]]),
    )
    const child = spawn(exe, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const stop = () => child.kill('SIGKILL')
    signal.addEventListener('abort', stop, { once: true })
    const chunks = []
    let length = 0,
      err = '',
      failed = false
    child.stdout.on('data', (data) => {
      length += data.length
      if (length > limit) {
        failed = true
        stop()
        return
      }
      chunks.push(data)
    })
    child.stderr.on('data', (data) => {
      err = (err + data.toString()).slice(-4096)
      if (probe && /Stream #0:\d+[^\r\n]*: Audio:/.test(err)) probe.audio = true
    })
    child.on('error', () => {
      failed = true
    })
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') failed = true
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) return reject(signal.reason)
      if (failed || code !== 0) {
        if (process.env.DSH_STUDIO_DEBUG === '1' && exe !== ps) console.error('FFmpeg', reason, err)
        reject(problem(reason))
      } else resolve(Buffer.concat(chunks))
    })
    child.stdin.end(input)
  })
}

const python = () => process.env.DSH_LIP_PYTHON || (win ? 'D:/pyvenv/python312/Scripts/python.exe' : '')
const landmark = () =>
  process.env.DSH_FACE_MODEL || join(process.env.LOCALAPPDATA || '', 'Yingxu', 'tools', 'face_landmarker.task')

/** @returns Whether the configured local interpreter and face model exist. */
export function lipAvailable() {
  return existsSync(python()) && existsSync(landmark())
}

/** @param {object} settings Confirmed speaker and optional first-frame mouth corners.
 * @param {string} cwd Private export directory.
 * @param {AbortSignal} signal Render lifetime.
 */
export async function matchLips(settings, cwd, signal) {
  if (!lipAvailable()) throw problem('syncMissing')
  const reply = await run(
    python(),
    ['-I', '-B', fileURLToPath(new URL('./lips.py', import.meta.url)), landmark()],
    {
      cwd,
      signal,
      input: Buffer.from(JSON.stringify(settings.sync === 'manual' ? settings.mouth : null)),
      reason: 'syncRun',
      limit: 2000,
    },
  )
  if (reply.toString().trim() !== 'ok') throw problem('syncTrack')
}

/** @param {string[]} args Trusted FFmpeg options.
 * @param {object} options Working directory, lifetime and input.
 * @returns Captured binary output.
 */
export function ff(args, options) {
  return run(
    binary(),
    [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      options.probe ? 'info' : 'error',
      '-y',
      '-filter_threads',
      '2',
      '-filter_complex_threads',
      '2',
      ...args,
    ],
    { reason: 'encodeError', ...options },
  )
}

function windows(value, signal) {
  return run(ps, ['-NonInteractive', '-NoProfile', '-EncodedCommand', script], {
    input: Buffer.from(JSON.stringify(value)).toString('base64'),
    signal,
    reason: 'voiceOffline',
  })
}

/** @param {AbortSignal} lifetime Studio lifecycle.
 * @returns Installed voices and encoder availability.
 */
export async function capabilities(lifetime) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(15000)])
  const [speech, tools] = await Promise.allSettled([
    win ? windows({ list: true }, signal).then((data) => JSON.parse(data.toString())) : [],
    ff(['-version'], { signal }),
  ])
  return {
    voices: speech.status === 'fulfilled' ? speech.value : [],
    ffmpeg: tools.status === 'fulfilled',
    keyed: Boolean(process.env.DSH_TTS_API_KEY),
  }
}

/** @param {object} line Spoken content.
 * @param {object} profile Chosen speaker.
 * @param {string} key Transient Doubao speech key.
 * @param {AbortSignal} signal Local deadline.
 * @param {Function} send HTTP transport for keyless tests.
 * @returns Raw mono 24 kHz PCM.
 */
export async function doubao(line, profile, key, signal, send = fetch) {
  if (!key) throw problem('voiceKey')
  const response = await send('https://openspeech.bytedance.com/api/v3/tts/unidirectional', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': key,
      'X-Api-Resource-Id': 'seed-tts-2.0',
      'X-Api-Request-Id': crypto.randomUUID(),
    },
    body: JSON.stringify({
      req_params: { text: line.text, speaker: profile.voice, audio_params: { format: 'pcm', sample_rate: 24000 } },
    }),
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw problem([401, 403].includes(response.status) ? 'voiceKey' : 'voiceRemote')
  }
  const parts = []
  let bytes = 0,
    buffer = '',
    depth = 0,
    quoted = false,
    escaped = false
  const decoder = new TextDecoder()
  function consume(text) {
    if (!text.trim()) return
    const chunk = JSON.parse(text)
    if (![0, 20000000].includes(chunk.code)) throw problem('voiceRemote')
    if (chunk.data) parts.push(Buffer.from(chunk.data, 'base64'))
  }
  for await (const data of response.body) {
    if ((bytes += data.length) > 8 * 1024 * 1024) throw problem('voiceRemote')
    // HTTP chunks can split an object or carry several adjacent events.
    const chunk = decoder.decode(data, { stream: true })
    let start = 0
    for (let i = 0; i < chunk.length; i++) {
      const char = chunk[i]
      if (escaped) {
        escaped = false
        continue
      }
      if (quoted && char === '\\') {
        escaped = true
        continue
      }
      if (char === '"') {
        quoted = !quoted
        continue
      }
      if (quoted) continue
      if (char === '{') depth++
      if (char === '}' && --depth === 0) {
        consume(buffer + chunk.slice(start, i + 1))
        start = i + 1
        buffer = ''
      }
    }
    buffer += chunk.slice(start)
  }
  if (depth || buffer.trim() || decoder.decode()) throw problem('voiceRemote')
  const pcm = Buffer.concat(parts)
  if (!pcm.length || pcm.length % 2) throw problem('voiceRemote')
  return pcm
}

/** @param {object} line Timed dialogue.
 * @param {object} profile Actor assignment.
 * @returns Key for the unprocessed recording, independent of timing.
 */
export function speechId(line, profile) {
  return createHash('sha256')
    .update(
      JSON.stringify(
        profile.engine === 'minimax'
          ? [profile.engine, profile.model, profile.voice, profile.emotion, line.text]
          : [profile.engine, profile.voice, line.text],
      ),
    )
    .digest('hex')
}

async function miniSpeech(line, profile, key, signal) {
  if (!key) throw problem('miniKey')
  const res = await fetch('https://api.minimax.cn/v1/t2a_v2', {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: profile.model,
      text: line.text,
      stream: false,
      output_format: 'hex',
      voice_setting: {
        voice_id: profile.voice,
        ...(profile.emotion === 'auto' ? {} : { emotion: profile.emotion }),
      },
      audio_setting: { format: 'pcm', sample_rate: 24000, channel: 1 },
    }),
  })
  if (!res.ok || !res.body) {
    await res.body?.cancel()
    throw problem([401, 402, 403, 429].includes(res.status) ? 'miniAccess' : 'miniSpeechError')
  }
  const chunks = []
  let length = 0
  for await (const chunk of res.body) {
    if ((length += chunk.length) > 16 * 1024 * 1024) throw problem('miniSpeechError')
    chunks.push(chunk)
  }
  const reply = JSON.parse(Buffer.concat(chunks).toString())
  const code = reply?.base_resp?.status_code
  if ([1002, 1004, 1008, 2049, 2056, 2067, 2068].includes(code)) throw problem('miniAccess')
  const hex = reply?.data?.audio
  if (code !== 0 || typeof hex !== 'string' || !hex.length || hex.length % 4 || /[^0-9a-f]/i.test(hex))
    throw problem('miniSpeechError')
  return Buffer.from(hex, 'hex')
}

/** @param {object} line Timed dialogue.
 * @param {object} profile Actor assignment.
 * @param {string} key Transient cloud credential.
 * @param {AbortSignal} parent Job lifetime.
 * @returns Raw mono 24 kHz recording.
 */
export async function speak(line, profile, key, parent) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(90000)])
  if (profile.engine === 'doubao' || profile.engine === 'minimax') {
    try {
      if (profile.engine === 'minimax') return await miniSpeech(line, profile, key, signal)
      return await doubao(line, profile, key, signal)
    } catch (error) {
      if (error instanceof HarnessError) throw error
      throw problem('voiceRemote')
    }
  }
  const input = await windows({ voice: profile.voice, text: line.text }, signal)
  return ff(['-f', 'wav', '-i', 'pipe:0', '-ar', '24000', '-ac', '1', '-f', 's16le', 'pipe:1'], {
    signal,
    input,
    reason: 'voiceOffline',
  })
}

/** @param {Buffer} pcm Original recording.
 * @param {object} profile Saved rate and volume.
 * @param {number} ms Time slot in milliseconds.
 * @param {AbortSignal} signal Job lifetime.
 * @returns Audio adjusted to fit a cue without clipping words.
 */
export async function fit(pcm, profile, ms, signal) {
  if (ms < 120 || !pcm.length) throw problem('voiceTooLong')
  const speed = Math.max(profile.rate / 100, pcm.length / (48 * (ms - 50)))
  if (speed > 2.25) throw problem('voiceTooLong')
  const output = await ff(
    [
      '-f',
      's16le',
      '-ar',
      '24000',
      '-ac',
      '1',
      '-i',
      'pipe:0',
      '-af',
      'atempo=' + speed + ',volume=' + profile.gain / 100,
      '-f',
      's16le',
      'pipe:1',
    ],
    { signal, input: pcm },
  )
  if (output.length > ms * 48 + 2400) throw problem('voiceTooLong')
  return output.subarray(0, ms * 48)
}
