/** The editor, subtitle download and encoder share a millisecond timeline. */

/** @param {number} ms Position from the start.
 * @returns SRT timestamp.
 */
export function stamp(ms) {
  const pad = (value, n = 2) => String(Math.floor(value)).padStart(n, '0')
  return pad(ms / 3600000) + ':' + pad((ms / 60000) % 60) + ':' + pad((ms / 1000) % 60) + ',' + pad(ms % 1000, 3)
}

/** @param {object} p Project.
 * @param {object[]} episodes Episodes in playback order.
 * @returns Shots and spoken cues with absolute times.
 */
export function timeline(p, episodes) {
  const entries = []
  let start = 0
  const names = new Map(p.characters.map((person) => [person.name, person.id]))
  for (const ep of episodes)
    for (const [i, shot] of ep.shots.entries()) {
      const end = start + shot.seconds * 1000
      const lines = []
      for (const raw of shot.dialogue.split(/\r?\n/)) {
        const match = raw.trim().match(/^([^:：]{1,100})[:：](.*)$/u)
        const name = match?.[1].trim() || '旁白'
        const role = names.get(name) ?? (name === '旁白' ? 'narrator' : 'name/' + name)
        const text = (match ? match[2] : raw).trim()
        for (const part of text.match(/.{1,30}(?:[，。！？、；,.!?;]|$)|.{1,30}/gu) ?? []) {
          if (part.trim()) lines.push({ role, name, text: part.trim(), weight: Math.max(3, [...part].length) })
        }
      }
      const sum = lines.reduce((n, c) => n + c.weight, 0)
      let pos = 0
      const point = () => start + Math.round((pos / sum) * (end - start))
      const cues = lines.map((c) => {
        const from = point()
        pos += c.weight
        return { ...c, from, to: point() }
      })
      entries.push({ ep: ep.id, index: i, shot, start, end, cues, target: 'shots/' + ep.id + '/' + shot.id })
      start = end
    }
  return entries
}

/** @param {object[]} entries Timed shots.
 * @param {boolean} speakers Prefix speakers in visible subtitles.
 * @returns Standalone UTF-8 subtitle text.
 */
export function subtitles(entries, speakers) {
  return entries
    .flatMap((e) => e.cues)
    .map((c, i) =>
      [i + 1, stamp(c.from) + ' --> ' + stamp(c.to), (speakers ? c.name + '：' : '') + c.text, ''].join('\n'),
    )
    .join('\n')
}

/** @param {object} project Project cast.
 * @param {string[]} local Installed Windows voices.
 * @param {object} mix Saved project settings.
 * @returns Voice assignments including speakers that have no cast card.
 */
export function cast(project, local, mix) {
  const roles = new Map([['narrator', '旁白'], ...project.characters.map((c) => [c.id, c.name])])
  for (const entry of timeline(project, project.episodes)) for (const c of entry.cues) roles.set(c.role, c.name)
  return [...roles].map(([role, name], i) => ({
    role,
    name,
    ...(mix.voices.find((v) => v.role === role) ?? {
      engine: 'windows',
      voice: local[i % local.length] ?? '',
      rate: 100,
      gain: 100,
    }),
  }))
}

/** Speech synthesis models and emotion codes shared with the host validator. */
export const speechModels = ['speech-2.8-hd', 'speech-2.8-turbo']
export const moods = [
  'auto',
  'calm',
  'happy',
  'sad',
  'angry',
  'fearful',
  'disgusted',
  'surprised',
  'fluent',
  'whisper',
]

/** @param {object} mix Saved directions keyed to stable episode and shot ids.
 * @param {object} entry Timed shot.
 * @returns Its direction, if any.
 */
export function directionFor(mix, entry) {
  return mix.directions?.find((d) => d.episode === entry.ep && d.shot === entry.shot.id)
}

/** @returns An empty mix with no external service selected. */
export function newMix() {
  return {
    voices: [],
    tracks: [],
    directions: [],
    smart: false,
    original: 0,
    dub: true,
    burn: true,
    speakers: false,
    quality: '720p',
  }
}
