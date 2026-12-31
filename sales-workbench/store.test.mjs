/** Sales workflow checks against an isolated SQLite database. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createStore, today } from './store.mjs'

test('Customer changes, conflicts and history stay inside one workspace', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const run = createStore(db)
  const send = (op, fields = {}) => run({ space: 'live', op, ...fields }).items
  const demo = run({ space: 'demo', op: 'read' }).items
  assert.deepEqual(send('read'), [])
  const data = {
    name: '测试公司',
    owner: '林晓',
    phone: '',
    contact: '',
    amount: 1200,
    stage: '初步接洽',
    action: '',
    due: '',
  }
  const [{ id, rev }] = send('customer', { data })
  assert.throws(() => send('customer', { data }), { code: 'CONFLICT' })
  const entry = {
    id,
    rev,
    data: { raw: '明天报价', summary: '需求确认', stage: '需求确认', action: '报价', due: today(1) },
  }
  const [note, customer] = send('note', entry)
  assert.equal(customer.due, today(1))
  assert.equal(note.customer, id)
  assert.equal(note.day, today())
  assert.throws(() => send('note', entry), { code: 'CONFLICT' })
  assert.throws(() =>
    send('note', { ...entry, rev: customer.rev, data: { ...entry.data, due: '2026-02-31' } }),
  )
  const [, edited] = send('customer', { id, rev: customer.rev, data: { ...data, owner: '周宁' } })
  const [history, archived] = send('archive', { id, rev: edited.rev })
  assert.equal(history.owner, '林晓')
  assert.equal(archived.archived, true)
  assert.equal(send('archive', { id, rev: archived.rev })[1].archived, false)
  assert.equal(send('read').length, 2)
  assert.deepEqual(run({ space: 'demo', op: 'read' }).items, demo)
})
