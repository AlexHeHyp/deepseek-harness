/** Isolated project persistence and assistant regressions. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { sample } from './zh.mjs'
import { mediaDefaults, routes, split, workflows, prompts } from './model.mjs'
import { repository } from './store.mjs'
import { draft } from './assistant.mjs'

function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = repository(db, 'one')
  const row = store.execute({ op: 'create', data: sample() })
  assert.ok(row.id)
  return { db, store, row }
}

test('cloud projects prefer configured MiniMax while local projects keep ComfyUI', () => {
  assert.deepEqual(mediaDefaults(routes[0], true), { image: 'minimax', video: 'minimax' })
  assert.deepEqual(mediaDefaults(routes[0], false), { image: 'seedream', video: 'seedance' })
  assert.deepEqual(mediaDefaults(routes[1], true), { image: 'basic', video: 'motion' })
})

test('stale edits, stale deletes and cross-owner reads cannot change a production', (t) => {
  const { db, store, row } = setup(t)
  const other = repository(db, 'two')
  assert.deepEqual(other.execute({ op: 'list' }).projects, [])
  const read = { op: 'read', id: row.id }
  assert.equal(other.execute(read).error, 'conflict')
  const save = { op: 'save', ...row }
  save.data.title = '新标题'
  assert.equal(store.execute(save).version, 2)
  assert.equal(store.execute(save).error, 'conflict')
  assert.equal(store.execute({ op: 'delete', id: row.id, version: 1 }).error, 'conflict')
  assert.equal(store.execute(read).data.title, '新标题')
})

test('broken links, duplicate names, unsupported durations and unknown fields are rejected', (t) => {
  const { store, row } = setup(t)
  const p = row.data
  for (const mutate of [
    (x) => x.characters.pop(),
    (x) => x.scenes.shift(),
    (x) => (x.characters[0].name = x.characters[1].name),
    (x) => (x.episodes[0].shots[0].seconds = 0),
    (x) => (x.owner = 'other'),
    (x) => x.episodes.push(x.episodes[0]),
  ]) {
    const data = structuredClone(p)
    mutate(data)
    assert.equal(store.execute({ op: 'create', data }).error, 'invalid')
  }
})

test('paragraphs retain location and dialogue, exports resolve the latest reference without changing the template', () => {
  const p = sample()
  const e = p.episodes[0]
  e.shots = split(p, e.script.replaceAll('\n', '\r\n'))
  assert.equal(e.shots.length, 3)
  assert.equal(e.shots[2].scene, p.scenes[0].id)
  assert.match(e.shots[1].dialogue, /林晚：/)
  p.characters[0].visual = '蓝围巾'
  const input = { 6: { class_type: 'CLIPTextEncode', inputs: { text: 'original' } } }
  const jobs = workflows(input, '6', prompts(p, e))
  assert.match(jobs[0].prompt[6].inputs.text, /蓝围巾/)
  assert.equal(input[6].inputs.text, 'original')
  assert.throws(() => workflows(input, '7', prompts(p, e)))
})

test('recorded draft request precedes dispatch, incomplete answers cannot overwrite an episode', async (t) => {
  const { db, store, row } = setup(t)
  const query = db.prepare('SELECT kind,body FROM events ORDER BY rowid')
  let finish = 'max-tokens'
  const ctx = {
    agentDefaultModel: { currentSelection: () => ({ model: 'test' }) },
    llm: {
      listProviders: () => [{ id: 'minimax-cn' }],
      listModels: async () => [{ id: 'MiniMax-M4' }],
      prepareCall: async (config) => ({
        config,
        async *stream({ signal, ...options }) {
          signal.throwIfAborted()
          assert.deepEqual(JSON.parse(query.all().at(-1).body).options, options)
          yield { type: 'text-delta', text: '新剧本' }
          yield { type: 'finish', reason: { kind: finish } }
        },
      }),
    },
  }
  const input = {
    op: 'draft',
    task: 'script',
    id: row.id,
    version: 1,
    episode: row.data.episodes[0].id,
    instruction: '',
  }
  const call = () => draft(ctx, store, input, new AbortController().signal)
  assert.equal((await call()).error, 'model')
  finish = 'stop'
  input.selection = 'minimax-cn/unlisted'
  assert.equal((await call()).error, 'invalid')
  input.selection = 'minimax-cn/MiniMax-M4'
  assert.deepEqual(await call(), { value: '新剧本' })
  assert.equal(JSON.parse(query.all().at(-2).body).options.model, 'MiniMax-M4')
  assert.deepEqual(
    query.all().map((r) => r.kind),
    ['request', 'response', 'request', 'response'],
  )
  assert.deepEqual(store.execute({ op: 'read', id: row.id }), row)
  store.execute({ op: 'delete', id: row.id, version: 1 })
  assert.equal(query.all().length, 0)
})
