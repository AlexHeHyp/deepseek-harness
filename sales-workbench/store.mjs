/** SQLite storage for independent sample and live workspaces. */
import { z } from 'zod'

/** Pipeline order. */
export const stages = ['初步接洽', '需求确认', '已报价', '商务谈判', '已成交', '已流失']
/** Local calendar date.
 * @param {number} offset Days from today.
 * @returns {string} ISO date.
 */
export function today(offset = 0) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
const label = z.string().trim().min(1).max(100)
const brief = z.string().trim().max(500)
const date = z.union([z.iso.date(), z.literal('')])
const step = { stage: z.enum(stages), action: brief, due: date }
const customer = z.object({
  name: label,
  owner: label,
  contact: brief,
  phone: brief,
  amount: z.number().nonnegative().max(1e12),
  ...step,
})
const note = z.object({
  raw: z.string().trim().min(1).max(6000),
  summary: z.string().trim().min(1).max(6000),
  ...step,
})
const article = z.object({ title: label, category: label, content: z.string().trim().min(1).max(200000) })
const request = z.object({
  space: z.enum(['demo', 'live']),
  op: z.enum(['read', 'customer', 'note', 'article', 'remove', 'archive']),
  id: z.number().int().positive().optional(),
  rev: z.number().int().optional(),
  data: z.unknown().optional(),
})
function check(ok) {
  if (!ok) throw Object.assign(new Error('Conflict'), { code: 'CONFLICT' })
}

function seed(insert) {
  const names = [
    '云帆智能科技',
    '远山精密制造',
    '星海医疗器械',
    '南方新材料',
    '青禾新能源',
    '和盛工业',
    '澄明自动化',
    '启航电子',
  ]
  const actions = [
    '确认样品测试结果',
    '发送第二版报价单',
    '预约线上产品演示',
    '确认合同付款条款',
    '补充产品认证资料',
    '确认首批交货时间',
    '收集设备规格',
    '安排现场技术交流',
  ]
  const summaries = [
    '客户已收到样品，正在开展耐温测试。',
    '采购希望增加阶梯报价，预计月用量 500 件。',
    '技术团队希望了解 A100 的应用场景。',
    '法务已审阅合同，付款条款待双方确认。',
    '客户需要补充材料认证后再评估。',
    '已签约首批订单，等待仓库排期。',
    '初次电话沟通，客户对自动化改造有兴趣。',
    '客户计划下月启动新产线，邀请技术人员到场。',
  ]
  names.forEach((name, i) => {
    const owner = ['林晓', '陈默', '周宁'][i % 3],
      stage = stages[[1, 2, 0, 3, 1, 4, 0, 2][i]]
    const action = actions[i],
      due = today([-1, 0, 0, 1, 2, 3, 5, 6][i])
    const id = insert(
      'demo',
      'customer',
      {
        name,
        owner,
        stage,
        action,
        due,
        amount: [86000, 125000, 48000, 260000, 92000, 68000, 30000, 156000][i],
        contact: ['王经理', '李总', '赵工', '周经理', '钱工', '陈经理', '吴总', '孙经理'][i],
        phone: '',
      },
      today(-i),
    )
    insert(
      'demo',
      'note',
      { customer: id, name, owner, stage, action, due, raw: summaries[i], summary: summaries[i] },
      today(-Math.floor(i / 2)),
    )
  })
  for (const [title, category, content] of [
    [
      'A100 产品选型指南',
      '产品资料',
      '示例产品 A100 适合自动化生产线。选型时请核实工作温度、安装尺寸、月用量与认证要求。\n\n寄样前请与工程师确认规格，并约定测试反馈日期。',
    ],
    [
      '阶梯报价与折扣审批',
      '商务政策',
      '示例流程：询问预计月采购量，按样品、小批量、批量三个档位准备报价。额外折扣需先取得主管确认。',
    ],
    [
      '客户反馈价格偏高时如何回应',
      '销售话术',
      '先确认对比规格、运费和售后范围是否一致。可以询问：如果我们根据季度采购量提供阶梯方案，您希望优先解决哪一项成本？',
    ],
  ])
    insert('demo', 'article', { title, category, content }, today())
}

/** Initialize the workspace and return a transactional command handler.
 * @param {import('node:sqlite').DatabaseSync} db Dedicated connection.
 * @returns {Function} Validated command handler.
 */
export function createStore(db) {
  db.exec(
    'PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY AUTOINCREMENT, space TEXT,kind TEXT,day TEXT,rev INTEGER DEFAULT 1,body TEXT)',
  )
  const insert = (space, kind, data, day) =>
    db
      .prepare('INSERT INTO items(space,kind,day,body) VALUES(?,?,?,?)')
      .run(space, kind, day, JSON.stringify(data)).lastInsertRowid
  const rows = (space) =>
    db
      .prepare('SELECT * FROM items WHERE space=? ORDER BY id DESC')
      .all(space)
      .map(({ id, kind, day, rev, body }) => ({ ...JSON.parse(body), id, kind, day, rev }))
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  transaction(() => {
    if (!db.prepare('PRAGMA user_version').get().user_version) {
      seed(insert)
      db.exec('PRAGMA user_version=1')
    }
  })
  return (input) => {
    const { space, op, id, rev, data } = request.parse(input)
    if (op !== 'read')
      transaction(() => {
        const all = rows(space),
          old = all.find((r) => r.id === id)
        if (id !== undefined) check(old && old.rev === rev)
        if (op === 'remove') {
          check(old?.kind === 'article')
          db.prepare('DELETE FROM items WHERE id=?').run(id)
          return
        }
        let value,
          kind = op
        if (op === 'note' || op === 'archive') {
          check(old?.kind === 'customer')
          kind = 'customer'
          const { id: ignore, rev: version, kind: type, day, ...fields } = old
          if (op === 'archive') value = { ...fields, archived: !old.archived }
          else {
            const entry = note.parse(data)
            insert(space, 'note', { ...entry, customer: id, name: old.name, owner: old.owner }, today())
            value = { ...fields, action: entry.action, due: entry.due, stage: entry.stage }
          }
        } else {
          check(!old || old.kind === op)
          value = (op === 'customer' ? customer : article).parse(data)
          if (op === 'customer')
            check(
              !all.some(
                (r) =>
                  r.kind === 'customer' && r.id !== id && r.name.toLowerCase() === value.name.toLowerCase(),
              ),
            )
        }
        if (old) db.prepare('UPDATE items SET body=?,rev=rev+1 WHERE id=?').run(JSON.stringify(value), id)
        else insert(space, kind, value, today())
      })
    return { items: rows(space), today: today(), stages }
  }
}
