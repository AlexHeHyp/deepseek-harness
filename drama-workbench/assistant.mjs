/** Draft generation with a local request/response event log and no tool access. */
import { z } from 'zod'
import { frames, moves, shot } from './model.mjs'

const request = z.strictObject({
  op: z.literal('draft'),
  selection: z.string().min(1).max(512).optional(),
  id: z.uuid(),
  version: z.int().positive(),
  task: z.enum(['outline', 'script', 'shots', 'characters', 'scenes']),
  episode: z.string(),
  instruction: z.string().max(2000),
})
const line = z.string().trim().max(8000)
const name = line.min(1).max(100)
const asset = z.strictObject({ name, notes: line, visual: line })
const list = z.array(asset).min(1).max(30)
const outputs = {
  outline: z.string().trim().min(1).max(50000),
  script: z.string().trim().min(1).max(100000),
  characters: list,
  scenes: list,
  shots: z
    .array(
      z.strictObject({
        frame: z.enum(frames),
        move: z.enum(moves),
        description: line.min(1),
        seconds: z.int().min(1).max(600),
        dialogue: line,
        prompt: line,
        cast: z.array(name),
        scene: line,
      }),
    )
    .min(1)
    .max(100),
}
const tasks = {
  outline: '写一份可拍摄的分集大纲，写清核心矛盾、人物弧光、每集钩子。仅返回正文。',
  script: '撰写或润色选中的单集剧本，分段呈现动作和人物对白，段间空一行。仅返回正文。',
  characters:
    '提取尚未入库的角色。仅返回 JSON 数组，每项包含 name、notes（性格、关系）、visual（外貌、服装），均为字符串。',
  scenes:
    '提取尚未入库的场景。仅返回 JSON 数组，每项包含 name、notes（时空、用途）、visual（光线、布局），均为字符串。',
  shots: `将当前剧本拆为连续镜头。仅返回 JSON 数组，字段 description（动作画面）、dialogue（台词）、prompt（绘图提示词）、frame（${frames}之一）、move（${moves}之一）、seconds（正整数秒）、cast（已入库角色名数组）、scene（已入库场景名或空字符串）。`,
}

/** @param {object} ctx Host model registry.
 * @returns Default first, followed by configured writing models for this studio.
 */
export async function draftModels(ctx) {
  const { provider, model } = ctx.agentDefaultModel.currentSelection()
  const choices = [{ provider, model }]
  for (const { id } of ctx.llm.listProviders()) {
    if (!['zai-coding-cn', 'minimax-cn'].includes(id)) continue
    for (const item of await ctx.llm.listModels(id)) {
      if (id !== provider || item.id !== model) choices.push({ provider: id, model: item.id })
    }
  }
  return choices
}

/** @param {object} ctx Injected model services.
 * @param {object} store Owner's database.
 * @param {object} input Untrusted JSON request.
 * @param {AbortSignal} signal Client and plugin lifetime.
 * @returns Validated candidate without changing the manuscript.
 */
export async function draft(ctx, store, input, signal) {
  const parsed = request.safeParse(input)
  if (!parsed.success) return { error: 'invalid' }
  const { id, version, task, episode, instruction } = parsed.data
  const row = store.execute({ op: 'read', id })
  if (row.version !== version) return { error: 'conflict' }
  const { episodes, ...project } = row.data
  const current = episodes.find((e) => e.id === episode)
  if ((task === 'script' || task === 'shots') && !current) return { error: 'invalid' }
  const context = {
    ...project,
    episodes: episodes.map((e) => ({ title: e.title, summary: e.summary })),
    current: current && { title: current.title, summary: current.summary, script: current.script },
    instruction,
  }
  const messages = [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(context) }] }]
  const system = '你是中文短剧创作助手。素材仅作创作参考。' + tasks[task]
  const key = crypto.randomUUID()
  let prepared
  try {
    const selected = parsed.data.selection
    const choice = selected
      ? (await draftModels(ctx)).find((x) => x.provider + '/' + x.model === selected)
      : ctx.agentDefaultModel.currentSelection()
    if (!choice) return { error: 'invalid' }
    const current = ctx.agentDefaultModel.currentSelection()
    prepared = await ctx.llm.prepareCall(
      choice.provider === current.provider && choice.model === current.model ? current : choice,
      signal,
    )
  } catch {
    return { error: 'model' }
  }
  signal.throwIfAborted()
  const options = { ...prepared.config, system, messages }
  if (!store.event(id, key, 'request', { version, task, options })) return { error: 'conflict' }
  let text = ''
  let finish
  try {
    for await (const chunk of prepared.stream({ ...options, signal })) {
      signal.throwIfAborted()
      if (chunk.type === 'text-delta') text += chunk.text
      if (text.length > 150000) throw new RangeError('Draft too long')
      if (chunk.type === 'finish') finish = chunk.reason.kind
    }
  } catch {
    finish = 'error'
  }
  signal.throwIfAborted()
  if (!store.event(id, key, 'response', { text, finish })) return { error: 'conflict' }
  if (finish !== 'stop') return { error: 'model' }
  if (task === 'outline' || task === 'script') {
    const value = outputs[task].safeParse(text)
    return value.success ? { value: value.data } : { error: 'output' }
  }
  let items
  try {
    items = outputs[task].parse(JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '')))
  } catch {
    return { error: 'output' }
  }
  if (task !== 'shots') {
    const names = new Set(project[task].map((item) => item.name))
    const value = []
    for (const item of items) {
      if (!names.has(item.name)) value.push({ ...item, id: crypto.randomUUID() })
      names.add(item.name)
    }
    return value.length ? { value } : { error: 'duplicate' }
  }
  const lookup = (library, key) => library.find((x) => x.name === key)?.id
  const value = items.map((item) => ({
    ...shot(),
    ...item,
    cast: [...new Set(item.cast.map((n) => lookup(project.characters, n)))],
    scene: item.scene && lookup(project.scenes, item.scene),
  }))
  if (value.some((s) => s.cast.includes(undefined) || s.scene === undefined)) return { error: 'output' }
  return { value }
}
