/** Project data and deterministic storyboard operations shared by the page and tests. */
export const formats = ['真人短剧', '动画短剧', '漫剧', '混合形式', '其他']
export const aspects = ['9:16', '16:9', '1:1', '4:3', '3:4']
export const frames = ['远景', '全景', '中景', '近景', '特写', '大特写']
export const moves = ['固定', '推进', '拉远', '跟拍', '摇移', '环绕', '升降', '手持']
export const stages = ['构思中', '初稿', '定稿']
export const routes = ['云端 API', '本地 ComfyUI']

/** @param {string} route Project generation route.
 * @param {boolean} miniKeyed Whether the host has a MiniMax China credential.
 * @returns Initial media providers before a manual choice in this project.
 */
export function mediaDefaults(route, miniKeyed) {
  if (route !== routes[0]) return { image: 'basic', video: 'motion' }
  if (miniKeyed) return { image: 'minimax', video: 'minimax' }
  return { image: 'seedream', video: 'seedance' }
}

/** @returns A new episode with no external references. */
export function episode() {
  return { id: crypto.randomUUID(), title: '未命名分集', summary: '', script: '', stage: stages[0], shots: [] }
}

/** @returns An independent editable shot. */
export function shot() {
  return {
    id: crypto.randomUUID(),
    description: '',
    dialogue: '',
    prompt: '',
    frame: frames[2],
    move: moves[0],
    seconds: 4,
    cast: [],
    scene: '',
  }
}

/** @returns Initial values for a personal production. */
export function project() {
  return {
    title: '',
    format: formats[0],
    aspect: aspects[0],
    genre: '',
    style: '',
    outline: '',
    count: 12,
    duration: 90,
    route: routes[0],
    characters: [],
    scenes: [],
    episodes: [],
  }
}

/** Split on paragraphs, carrying explicit scene headings forward within one episode.
 * @param {object} p Project library.
 * @param {string} script Plain text with blank lines between beats.
 * @returns {object[]} Unsaved shots in reading order.
 */
export function split(p, script) {
  let scene = ''
  return script
    .split(/\r?\n\s*\r?\n/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const location = p.scenes.find((item) => part.includes(item.name))
      if (location) scene = location.id
      const lines = part.split(/\r?\n/)
      const spoken = (line) => /^[^：:\n]{1,15}[：:]/u.test(line) && !/^(场景|地点|时间|画面)[：:]/u.test(line)
      return {
        ...shot(),
        scene,
        description: lines.filter((line) => !spoken(line)).join('\n'),
        dialogue: lines.filter(spoken).join('\n'),
        cast: p.characters.filter((c) => part.includes(c.name)).map((c) => c.id),
      }
    })
}

/** Resolve visual references at export time so library changes reach every shot.
 * @param {object} p Production.
 * @param {object} s Shot.
 * @returns {string} Positive prompt.
 */
export function positive(p, s) {
  const describe = (item) => (item ? [item.name, item.visual].filter(Boolean).join('，') : '')
  return [
    p.format,
    p.style,
    describe(p.scenes.find((x) => x.id === s.scene)),
    ...p.characters.filter((x) => s.cast.includes(x.id)).map(describe),
    s.frame,
    s.move,
    s.description,
    s.prompt,
  ]
    .filter(Boolean)
    .join('；')
}

/** @param {object} p Production.
 * @param {object} ep Episode.
 * @returns {object[]} Provider-neutral prompt records.
 */
export function prompts(p, ep) {
  return ep.shots.map((s, i) => ({
    shot: i + 1,
    aspect_ratio: p.aspect,
    seconds: s.seconds,
    prompt: positive(p, s),
  }))
}

/** Insert each prompt into a user-selected CLIPTextEncode node of an API workflow.
 * @param {object} template Parsed API-format workflow.
 * @param {string} node Selected positive prompt node.
 * @param {object[]} records Prompt records.
 * @returns {object[]} Separate POST /prompt bodies, without sending requests.
 */
export function workflows(template, node, records) {
  if (
    !/^\d+$/.test(node) ||
    template?.[node]?.class_type !== 'CLIPTextEncode' ||
    typeof template[node].inputs?.text !== 'string'
  )
    throw new TypeError('CLIPTextEncode')
  return records.map((record) => {
    const prompt = structuredClone(template)
    prompt[node].inputs.text = record.prompt
    return { prompt }
  })
}
