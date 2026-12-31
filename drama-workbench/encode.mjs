/** Normalize each cut before concatenation. Only generated file names reach FFmpeg. */
import { appendFile, open, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ff, fit, problem, matchLips } from './sound.mjs'
import { subtitles, directionFor } from './timeline.mjs'

const audio = ['-f', 's16le', '-ar', '24000', '-ac', '1']
const video = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm']
const codec = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart']

/** @param {Buffer} input Uploaded user audio.
 * @param {AbortSignal} signal Operation lifetime.
 * @returns Audio-only MP3 with metadata removed.
 */
export async function normalizeSound(input, signal) {
  const data = await ff(
    [
      '-protocol_whitelist',
      'pipe',
      '-format_whitelist',
      'wav,mp3,flac',
      '-i',
      'pipe:0',
      '-map',
      '0:a:0',
      '-map_metadata',
      '-1',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      '-f',
      'mp3',
      'pipe:1',
    ],
    { signal, input, reason: 'soundInvalid' },
  )
  if (data.length < 512) throw problem('soundInvalid')
  return data
}

async function stageVideo(ctx, entry, index, seconds) {
  const { cwd, signal, mix, aspect } = ctx
  const [x, y] = aspect.split(':').map(Number)
  const scale = (mix.quality === '1080p' ? 1080 : 720) / Math.min(x, y)
  const width = Math.round((x * scale) / 2) * 2,
    height = Math.round((y * scale) / 2) * 2
  const input = join(cwd, 'source.bin')
  const output = 'cut' + index + '.mp4'
  const file = await open(input, 'w')
  try {
    for (const part of ctx.parts(entry)) {
      signal.throwIfAborted()
      await file.writeFile(part)
    }
  } finally {
    await file.close()
  }
  const probe = {}
  const direction = directionFor(mix, entry)
  const sync = direction && direction.sync !== 'off'
  if (sync) {
    ctx.progress('syncing', index)
    await ff(
      [
        ...video,
        '-i',
        'source.bin',
        '-map',
        '0:v:0',
        '-an',
        '-t',
        String(seconds),
        '-vf',
        'fps=24,scale=960:1280:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,tpad=stop_mode=clone:stop_duration=' +
          seconds,
        '-threads',
        '2',
        '-c:v',
        'ffv1',
        'face.avi',
      ],
      { cwd, signal, probe, reason: 'cutError' },
    )
    await writeFile(join(cwd, 'mouth.raw'), await readFile(join(cwd, 'mouth' + index + '.raw')))
    await matchLips(direction, cwd, signal)
    await unlink(join(cwd, 'face.avi'))
  }
  const filters = [
    'setpts=PTS-STARTPTS',
    'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
    'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2',
    'setsar=1',
    'fps=24',
    'tpad=stop_mode=clone:stop_duration=' + seconds,
  ]
  if (mix.smart) {
    filters.splice(
      1,
      0,
      "crop=w='if(lt(abs(iw/ih/" +
        width / height +
        '-1),0.06),min(iw,ih*' +
        width / height +
        "),iw)':h='if(lt(abs(iw/ih/" +
        width / height +
        '-1),0.06),min(ih,iw/' +
        width / height +
        "),ih)'",
    )
    if (!index) filters.push('fade=in:d=0.18')
    if (index === ctx.entries.length - 1) filters.push('fade=out:st=' + (seconds - 0.35) + ':d=0.35')
  }
  if (mix.burn && entry.cues.length) {
    const cues = entry.cues.map((c) => ({ ...c, from: c.from - entry.start, to: c.to - entry.start }))
    const clean = (str) =>
      str.replace(/[{}<>\\]/g, (c) => ({ '{': '｛', '}': '｝', '<': '＜', '>': '＞', '\\': '＼' })[c])
    const text = subtitles(
      [{ cues: cues.map((c) => ({ ...c, name: clean(c.name), text: clean(c.text) })) }],
      mix.speakers,
    )
    await writeFile(join(cwd, 'caption.srt'), text)
    const size = x < y ? 11 : 17
    filters.push(
      "subtitles=caption.srt:force_style='FontName=Microsoft YaHei,FontSize=" +
        size +
        ",Outline=1,Shadow=0,MarginV=26,Alignment=2'",
    )
  }
  const source = [...video, '-i', 'source.bin']
  await ff(
    [
      ...(sync ? ['-i', 'matched.avi'] : source),
      '-map',
      '0:v:0',
      '-an',
      '-map_metadata',
      '-1',
      '-vf',
      filters.join(','),
      '-t',
      String(seconds),
      '-c:v',
      'libx264',
      '-threads',
      '4',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-crf',
      '19',
      output,
    ],
    { cwd, signal, probe, reason: 'cutError' },
  )
  if (sync) await unlink(join(cwd, 'matched.avi'))
  if (mix.original) {
    const track = join(cwd, 'original.raw')
    if (probe.audio) {
      await ff([...source, '-map', '0:a:0', '-af', 'apad', '-t', String(seconds), ...audio, 'part.raw'], {
        cwd,
        signal,
        reason: 'cutError',
      })
      await appendFile(track, await readFile(join(cwd, 'part.raw')))
    } else await appendFile(track, Buffer.alloc(seconds * 48000))
  }
  await unlink(input)
  return 'file ' + output
}

async function soundtrack(ctx) {
  const { cwd, signal, entries, mix } = ctx
  const duration = entries.at(-1).end / 1000
  const args = [...audio, '-i', 'voice.raw']
  const filters = ['[1:a]aresample=48000,aformat=channel_layouts=stereo[voice]']
  let labels = '[voice]',
    idx = 2
  if (mix.original) {
    args.push(...audio, '-i', 'original.raw')
    filters.push('[2:a]volume=' + mix.original / 100 + '[orig]')
    labels += '[orig]'
    idx++
  }
  const duck = mix.smart && mix.dub && mix.tracks.some((t) => !t.shot && entries.some((e) => t.episode === e.ep))
  let music = 0
  if (duck) {
    const count = mix.tracks.filter((t) => !t.shot && entries.some((e) => t.episode === e.ep)).length
    filters.push(
      '[voice]asplit=' +
        (count + 1) +
        '[spoken]' +
        Array.from({ length: count }, (_, i) => '[key' + i + ']').join(''),
    )
    labels = labels.replace('[voice]', '[spoken]')
  }
  const sources = new Set()
  for (const track of mix.tracks) {
    const first = entries.find((s) => s.ep === track.episode && (!track.shot || s.shot.id === track.shot))
    if (!first) continue
    const start = first.start + track.offset
    const last = entries.findLast((s) => s.ep === first.ep).end
    if (start >= (track.shot ? first.end : last)) throw problem('soundTime')
    const name = 'sound' + track.uid + '.mp3'
    if (!sources.has(name)) {
      await writeFile(join(cwd, name), ctx.sound(track.uid))
      sources.add(name)
    }
    if (!track.shot) args.push('-stream_loop', '-1')
    args.push('-i', name)
    filters.push(
      '[' +
        idx +
        ':a]atrim=duration=' +
        (last - start) / 1000 +
        ',asetpts=PTS-STARTPTS,volume=' +
        track.gain / 100 +
        ',adelay=' +
        start +
        ':all=1[a' +
        idx +
        ']',
    )
    if (duck && !track.shot) {
      filters.push(
        '[a' +
          idx +
          '][key' +
          music++ +
          ']sidechaincompress=threshold=0.025:ratio=6:attack=20:release=380[duck' +
          idx +
          ']',
      )
      labels += '[duck' + idx + ']'
    } else labels += '[a' + idx + ']'
    idx++
  }
  filters.push(
    labels + 'amix=inputs=' + (idx - 1) + ':duration=first:normalize=0,alimiter=limit=0.95:latency=1[mix]',
  )
  await writeFile(join(cwd, 'mix.txt'), filters.join(';\n'))
  await ff(
    [
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      'cuts.txt',
      ...args,
      '-filter_complex_script',
      'mix.txt',
      '-map',
      '0:v:0',
      '-map',
      '[mix]',
      '-c:v',
      'copy',
      ...codec,
      '-t',
      String(duration),
      'master.mp4',
    ],
    { cwd, signal },
  )
}

/** @param {object} ctx Validated snapshot and owner-scoped source readers.
 * @returns Staged file with media type.
 */
export async function encode(ctx) {
  const { entries, signal, cwd, mix, mode } = ctx
  const track = join(cwd, 'voice.raw')
  for (const [i, entry] of entries.entries()) {
    signal.throwIfAborted()
    ctx.progress('dubbing', i)
    const bytes = Buffer.alloc((entry.end - entry.start) * 48)
    const d = directionFor(mix, entry)
    const mouth = mode === 'movie' && d && d.sync !== 'off' ? Buffer.alloc(bytes.length) : null
    if (mix.dub || mode === 'dub') {
      for (const cue of entry.cues) {
        signal.throwIfAborted()
        const base = ctx.profiles.get(cue.role)
        const profile =
          base.engine === 'minimax' && d?.role === cue.role && d.emotion !== 'inherit'
            ? { ...base, emotion: d.emotion }
            : base
        const pcm = await ctx.record(cue, profile)
        const ms = cue.to - cue.from
        const margin = mix.smart
          ? Math.max(
              0,
              Math.min(
                180,
                Math.floor((ms - 120) / 8),
                Math.floor((ms - ((pcm.length / 48) * 100) / profile.rate - 50) / 2),
              ),
            )
          : 0
        const line = await fit(pcm, profile, ms - margin * 2, signal)
        const start = cue.from - entry.start + margin
        line.copy(bytes, start * 48)
        if (mouth && cue.role === d.role) line.copy(mouth, start * 48)
      }
    }
    if (mouth) await writeFile(join(cwd, 'mouth' + i + '.raw'), mouth)
    await appendFile(track, bytes)
  }
  if (mode === 'dub') {
    await ff([...audio, '-i', 'voice.raw', ...codec, 'voice.m4a'], { cwd, signal })
    return { path: join(cwd, 'voice.m4a'), mime: 'audio/mp4' }
  }
  const cuts = []
  for (const [i, entry] of entries.entries()) {
    signal.throwIfAborted()
    ctx.progress('cutting', i)
    cuts.push(await stageVideo(ctx, entry, i, entry.shot.seconds))
  }
  await writeFile(join(cwd, 'cuts.txt'), cuts.join('\n') + '\n')
  ctx.progress('mixing', entries.length)
  await soundtrack(ctx)
  return { path: join(cwd, 'master.mp4'), mime: 'video/mp4' }
}
