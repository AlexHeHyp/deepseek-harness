/** Sales workspace browser controller. All user data is escaped before rendering. */
const $ = (s) => document.querySelector(s),
  page = $('#page'),
  dialog = $('dialog'),
  form = $('form')
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const paths = [
  'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  'M16 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M9 3a4 4 0 1 1 0 8 4 4 0 1 1 0-8M16 4q6 3 0 7M18 15q4 1 4 6',
  'M5 3h14v14H6a3 3 0 0 0 0 5h13M3 19V5q0-2 2-2M8 8h7M8 12h5',
  'M4 21V3h11l5 5v13zM14 3v6h6M8 17v-3M12 17v-6M16 17v-2',
  'M12 3v18M3 12h18',
  'M12 2a10 10 0 1 0 .01 0M12 6v6l4 2',
  'M12 3l2.5 7L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2zM19 2v5M16.5 4.5h5',
  'M6 6l12 12M6 18 18 6',
  'M5 12h14M13 6l6 6-6 6',
  'M20 20l-5-5M10 3a7 7 0 1 0 .01 0',
  'M3 17l6-6 4 4 8-10M15 5h6v6',
]
const icon = (i) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[i]}"/></svg>`
const labels = ['工作概览', '客户管理', '共享知识库', '日周报']
const button = (act, label, id = '', cls = '', i) =>
  `<button type="button" class="${cls}" data-act="${act}" data-id="${id}">${i == null ? '' : icon(i)}${label}</button>`
const options = (arr, v) => arr.map((x) => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('')
const money = (n) => '¥' + n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
const blank = (s) => `<div class="empty">${s}</div>`
let space = localStorage.salesSpace === 'live' ? 'live' : 'demo',
  tab = 0,
  state,
  customers,
  notes,
  docs,
  owners,
  owner = '',
  query = '',
  filter = '',
  period = 'day',
  date = '',
  timer,
  serial = 0
$('#space').value = space
function notify(text) {
  if (dialog.open) {
    $('#msg').textContent = text
    return
  }
  const el = $('#toast')
  el.textContent = text
  el.hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => (el.hidden = true), 4200)
}
async function api(op, extra = {}) {
  const res = await fetch('/sales-api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sales': '1' },
    body: JSON.stringify({ space, op, ...extra }),
  })
  if (res.status === 401 || res.status === 403) throw Error('登录已过期，请重新从启动窗口打开登录链接。')
  const data = await res.json()
  if (!res.ok) throw Error(data.error)
  return data
}
async function refresh(op = 'read', extra = {}) {
  const ticket = ++serial
  const result = await api(op, extra)
  if (ticket !== serial) return
  state = result
  customers = state.items.filter((x) => x.kind === 'customer')
  notes = state.items.filter((x) => x.kind === 'note')
  docs = state.items.filter((x) => x.kind === 'article')
  owners = [...new Set([...customers, ...notes].map((x) => x.owner))]
  if (!owners.includes(owner)) owner = ''
  $('#model').textContent = 'AI · ' + state.model
  render()
}
const mine = (x) => !owner || x.owner === owner
const active = () => customers.filter((x) => mine(x) && !x.archived)
const stamp = (d) => d.slice(5).replace('-', '/')
const badge = (s) => `<span class="badge b${state.stages.indexOf(s)}">${esc(s)}</span>`
function render() {
  $('nav').innerHTML = labels.map((s, i) => button('tab', s, i, i === tab ? 'selected' : '', i)).join('')
  const picker = `<select id="owner" aria-label="负责人"><option value="">全部成员</option>${options(owners, owner)}</select>`
  const top = [
    button('note', '记录跟进', '', 'primary', 6),
    button('customer', '新增客户', '', 'primary', 4),
    button('article', '新建知识', '', 'primary', 4),
    button('copy', '复制报告', '', 'primary', 3),
  ][tab]
  const day = new Date(state.today + 'T12:00:00').toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })
  page.innerHTML = `<div class="head"><div><h1>${labels[tab]}</h1><small>${day}　·　${space === 'demo' ? '演示数据，与团队空间分开保存' : '团队空间 · 本机共享'}</small></div><div class="tools">${tab === 2 ? '' : picker}${top}</div></div><section></section>`
  if (tab === 1 || tab === 2) {
    const cats = tab === 1 ? [...state.stages, '已归档'] : [...new Set(docs.map((x) => x.category))]
    $('section').innerHTML =
      `<div class="filters"><label class="search">${icon(9)}<input id="query" value="${esc(query)}" placeholder="${tab === 1 ? '搜索客户、联系人、电话' : '搜索标题或知识正文'}"></label><select id="filter"><option value="">${tab === 1 ? '全部阶段' : '全部分类'}</option>${options(cats, filter)}</select></div><div id="list"></div>`
    list()
  } else $('section').innerHTML = tab === 0 ? overview() : reports()
}
function list() {
  const matches = (s) => s.toLowerCase().includes(query.trim().toLowerCase())
  if (tab === 1)
    $('#list').innerHTML = table(
      customers.filter(
        (x) =>
          mine(x) &&
          matches(x.name + x.contact + x.phone) &&
          (filter === '已归档' ? x.archived : !x.archived && (!filter || x.stage === filter)),
      ),
    )
  else {
    const found = docs.filter((x) => (!filter || x.category === filter) && matches(x.title + x.content))
    $('#list').innerHTML = found.length
      ? `<div class="cards">${found.map((x) => `<button class="article" data-act="view" data-id="${x.id}"><span class="badge b1">${esc(x.category)}</span><h3>${esc(x.title)}</h3><p>${esc(x.content.slice(0, 180))}</p><small>${x.day} 创建　↗</small></button>`).join('')}</div>`
      : blank('暂无匹配知识，可新建条目或导入 TXT / Markdown 文档')
  }
}
function table(rows) {
  return !rows.length
    ? blank('暂无匹配客户，请新增客户或调整筛选。')
    : `<div class="panel scroll"><table><thead><tr><th>客户 / 联系人</th><th>阶段</th><th>负责人</th><th>商机金额</th><th>下次跟进</th><th>操作</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${button('detail', esc(x.name), x.id, 'name')}<small>${esc(x.contact)}　${esc(x.phone)}</small></td><td>${badge(x.stage)}</td><td>${esc(x.owner)}</td><td>${money(x.amount)}</td><td>${esc(x.due || '—')}</td><td>${x.archived ? button('archive', '恢复', x.id, 'link') : button('note', '跟进', x.id, 'link') + button('customer', '编辑', x.id, 'link')}</td></tr>`).join('')}</tbody></table></div>`
}
function overview() {
  const rows = active(),
    open = rows.filter((x) => state.stages.indexOf(x.stage) < 4)
  const due = rows.filter((x) => x.due && x.stage !== '已流失').sort((a, b) => a.due.localeCompare(b.due))
  const metrics = [
    ['客户总数', rows.length, 1],
    ['到期待办', due.filter((x) => x.due <= state.today).length, 5],
    ['今日跟进', notes.filter((x) => mine(x) && x.day === state.today).length, 3],
    ['进行中商机', money(open.reduce((s, x) => s + x.amount, 0)), 10],
  ]
  const tasks = due
    .slice(0, 6)
    .map(
      (x) =>
        `<div class="task"><span class="avatar">${esc(x.name[0])}</span><div class="grow">${button('detail', esc(x.name), x.id, 'name')}<small>${esc(x.action || '联系客户')} · ${esc(x.owner)}</small></div><span class="when ${x.due < state.today ? 'late' : ''}">${x.due === state.today ? '今天' : (x.due < state.today ? '逾期 ' : '') + stamp(x.due)}</span>${button('note', '跟进', x.id, 'soft')}</div>`,
    )
    .join('')
  return `<div class="metrics">${metrics.map(([s, v, i]) => `<div class="metric"><div><span>${s}</span><strong>${v}</strong></div><i>${icon(i)}</i></div>`).join('')}</div>
  <div class="columns"><div class="panel"><h2>跟进日程 ${button('tab', '全部客户 →', 1, 'link')}</h2>${tasks || blank('暂无待办，给客户设置下次跟进日期即可在这里查看。')}</div>
  <div class="side"><div class="panel"><h2>客户阶段 <small>${rows.length} 家</small></h2>
  ${state.stages
    .map((s, i) => {
      const n = rows.filter((x) => x.stage === s).length
      return `<div class="bar"><span>${s}</span><progress value="${n}" max="${rows.length || 1}"></progress>${n}</div>`
    })
    .join('')}</div>
  <div class="panel"><h2>团队知识 ${button('tab', '查看全部 →', 2, 'link')}</h2>${
    docs
      .slice(0, 3)
      .map((x) => button('view', esc(x.title), x.id, 'doc', 2))
      .join('') || blank('还没有知识条目')
  }</div></div></div>`
}
function reports() {
  const chosen = date || state.today
  const d = new Date(chosen + 'T12:00:00Z')
  if (period === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  const from = d.toISOString().slice(0, 10)
  if (period === 'week') d.setUTCDate(d.getUTCDate() + 6)
  const to = d.toISOString().slice(0, 10)
  const inside = (x) => mine(x) && x.day >= from && x.day <= to
  const entries = notes.filter(inside),
    added = customers.filter(inside)
  const latest = entries.filter((x, i) => entries.findIndex((y) => x.customer === y.customer) === i)
  const byMember = owners
    .filter((member) => [...added, ...entries].some((x) => x.owner === member))
    .map((member) => {
      const calls = entries.filter((x) => x.owner === member)
      return (
        member +
        '　新增 ' +
        added.filter((x) => x.owner === member).length +
        ' 家，跟进 ' +
        calls.length +
        ' 次，覆盖 ' +
        new Set(calls.map((x) => x.customer)).size +
        ' 家'
      )
    })
  const report = [
    (owner || '团队') +
      '销售' +
      (period === 'week' ? '周报' : '日报') +
      '  ' +
      from +
      (to === from ? '' : ' 至 ' + to),
    '新增客户 ' + added.length + ' 家　跟进 ' + entries.length + ' 次　覆盖 ' + latest.length + ' 家',
    ...(!owner && byMember.length ? ['成员明细\n' + byMember.join('\n')] : []),
    '新增客户\n' + (added.map((x) => x.name + ' · ' + x.owner).join('、') || '暂无新增'),
    '客户进展\n' +
      (entries
        .map((x) => stamp(x.day) + '　' + x.name + ' · ' + x.owner + ' [' + x.stage + ']\n' + x.summary)
        .join('\n\n') || '暂无跟进'),
    '下一步计划\n' +
      (latest
        .filter((x) => x.action || x.due)
        .map((x) => (x.due || '待定') + '　' + x.name + ' · ' + x.owner + '　' + (x.action || '跟进'))
        .join('\n') || '暂无计划'),
  ].join('\n\n')
  return `<div class="filters">${button('day', '日报', '', period === 'day' ? 'primary' : '')}${button('week', '周报', '', period === 'week' ? 'primary' : '')}<input type="date" id="date" value="${chosen}">${button('download', '下载文本')}</div><div class="panel paper"><small>根据客户和跟进记录实时生成 · 周一至周日为一周</small><pre id="report">${esc(report)}</pre></div>`
}
const field = (title, key, value = '', type = 'text', attr = '') =>
  `<label>${title}<input name="${key}" type="${type}" value="${esc(value)}" ${attr}></label>`
const area = (title, key, value = '', attr = '') =>
  `<label>${title}<textarea name="${key}" ${attr}>${esc(value)}</textarea></label>`
const stage = (x) => `<label>客户阶段<select name="stage">${options(state.stages, x.stage)}</select></label>`
const plan = (x) =>
  `<div class="pair">${stage(x)}${field('下次跟进', 'due', x.due, 'date')}</div>${field('下一步行动', 'action', x.action, 'text', 'maxlength="500"')}`
function open(title, content, save, extra = '') {
  form.innerHTML = `<h2>${title}${button('close', '关闭', '', 'link', 7)}</h2>${content}<div id="msg" role="status"></div><div class="bottom">${extra}${save ? `<button class="primary" type="submit">${save}</button>` : ''}</div>`
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
}
function selectCustomer() {
  const x = customers.find((c) => c.id === Number(form.elements.customer.value))
  $('#plan').innerHTML = plan(x)
}
function edit(act, x) {
  const id = x?.id,
    c = x || {}
  if (act === 'detail') {
    const history = notes.filter((n) => n.customer === id)
    open(
      esc(c.name),
      `<div class="info">${badge(c.stage)}　${esc(c.owner)}　${money(c.amount)}<p>${esc(c.contact)}　${esc(c.phone)}</p>下次跟进　${esc(c.due || '待定')}　${esc(c.action)}</div><h3>跟进历史 · ${history.length}</h3>` +
        history
          .map(
            (n) =>
              `<article><small>${n.day} · ${esc(n.owner)} · ${n.stage}</small><pre>${esc(n.summary)}</pre><small>${esc(n.due)}　${esc(n.action)}</small><details><summary>原文</summary><pre>${esc(n.raw)}</pre></details></article>`,
          )
          .join(''),
      null,
      button('archive', c.archived ? '恢复客户' : '归档客户', id) +
        (c.archived ? '' : button('customer', '编辑', id) + button('note', '记录跟进', id, 'primary')),
    )
    return
  }
  if (act === 'view') {
    open(
      esc(c.title),
      `<small>${esc(c.category)} · ${c.day}</small><pre>${esc(c.content)}</pre>`,
      null,
      button('remove', '删除', id) + button('article', '编辑知识', id, 'primary'),
    )
    return
  }
  if (act === 'customer')
    open(
      id ? '编辑客户' : '新增客户',
      field('客户名称', 'name', c.name, 'text', 'required maxlength="100"') +
        '<div class="pair">' +
        field('联系人', 'contact', c.contact) +
        field('电话 / 微信', 'phone', c.phone) +
        '</div><div class="pair">' +
        field(
          '负责人',
          'owner',
          c.owner || owner,
          'text',
          'required list="people" maxlength="100" placeholder="输入或选择姓名"',
        ) +
        `<datalist id="people">${options(owners)}</datalist>` +
        field('商机金额（元）', 'amount', c.amount || 0, 'number', 'min="0" step="0.01" required') +
        '</div>' +
        plan(c),
      '保存客户',
    )
  if (act === 'article')
    open(
      id ? '编辑知识' : '新建知识',
      field('标题', 'title', c.title, 'text', 'required maxlength="100"') +
        field('分类', 'category', c.category || '产品资料', 'text', 'required maxlength="100"') +
        '<label>导入文本（可选）<input type="file" id="file" accept=".txt,.md"></label>' +
        area('正文', 'content', c.content, 'required maxlength="200000" rows="9"'),
      '保存知识',
    )
  if (act === 'note') {
    const available = active()
    if (!available.length) return notify('请先添加客户')
    open(
      '记录跟进',
      `<label>跟进客户<select name="customer">${available.map((r) => `<option value="${r.id}" ${r.id === id ? 'selected' : ''}>${esc(r.name)} · ${esc(r.owner)}</option>`).join('')}</select></label>` +
        area(
          '沟通原文',
          'raw',
          '',
          'required maxlength="6000" rows="3" placeholder="例如：客户已收到样品，下周三电话确认测试结果。"',
        ) +
        `<div class="tools">${button('ai', 'AI 整理', '', 'soft', 6)}<small>仅原文发送至 ${esc(state.model)}，请核对结果</small></div>` +
        area(
          '跟进摘要',
          'summary',
          '',
          'required maxlength="6000" rows="3" placeholder="可直接手填，或使用 AI 整理"',
        ) +
        '<div id="plan"></div>',
      '确认并更新客户',
    )
    selectCustomer()
  }
  form.onsubmit = async (event) => {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(form))
    const target = act === 'note' ? customers.find((r) => r.id === Number(data.customer)) : c
    if (act === 'customer') data.amount = Number(data.amount)
    await save(act, target, data)
  }
}
let busy = false
function lock(on) {
  busy = on
  for (const el of form.elements) el.disabled = on
}
dialog.oncancel = (e) => {
  if (busy) e.preventDefault()
}
async function save(op, x, data) {
  if (busy) return
  lock(true)
  try {
    await refresh(op, { id: x.id, rev: x.rev, data })
    dialog.close()
    notify('已保存')
  } catch (e) {
    if (dialog.open) $('#msg').textContent = e.message
    else notify(e.message)
  } finally {
    lock(false)
  }
}
async function dispatch(act, id) {
  const x = state?.items.find((item) => item.id === id)
  if (act === 'close') return dialog.close()
  if (act === 'tab') {
    tab = id
    query = filter = ''
    render()
    await refresh()
    return
  }
  if (act === 'day' || act === 'week') {
    period = act
    render()
    return
  }
  if (act === 'copy') {
    await navigator.clipboard.writeText($('#report').textContent)
    return notify('报告已复制')
  }
  if (act === 'download') {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob(['\ufeff', $('#report').textContent], { type: 'text/plain;charset=utf-8' }),
    )
    a.download = '销售' + (period === 'day' ? '日报' : '周报') + (date || state.today) + '.txt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    return
  }
  if (act === 'remove' || act === 'archive') {
    if (
      confirm(
        act === 'remove'
          ? '确定删除这条知识？'
          : x.archived
            ? '恢复此客户？'
            : '归档此客户？历史记录仍会保留。',
      )
    )
      await save(act, x)
    return
  }
  if (act === 'ai') {
    const f = form.elements
    if (!f.raw.reportValidity()) return
    lock(true)
    $('#msg').textContent = '正在整理，请稍候…'
    try {
      const result = await api('extract', { raw: f.raw.value })
      f.summary.value = result.summary
      if (state.stages.includes(result.stage)) f.stage.value = result.stage
      if (result.action) f.action.value = result.action
      if (result.due) f.due.value = result.due
      $('#msg').textContent = '已填入建议，请核对阶段和日期后保存。'
    } finally {
      lock(false)
    }
    return
  }
  edit(act, x)
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]')
  if (b)
    dispatch(b.dataset.act, Number(b.dataset.id)).catch((error) => {
      if (dialog.open) $('#msg').textContent = error.message
      else notify(error.message)
    })
})
document.addEventListener('input', (e) => {
  if (e.target.id === 'query') {
    query = e.target.value
    list()
  }
})
document.addEventListener('change', async (e) => {
  const t = e.target
  if (t.name === 'customer') {
    selectCustomer()
    if (form.elements.raw.value)
      $('#msg').textContent = '已切换客户，请确认原文、摘要与客户一致，并重新核对跟进计划。'
  }
  if (t.id === 'owner') {
    owner = t.value
    render()
  }
  if (t.id === 'filter') {
    filter = t.value
    list()
  }
  if (t.id === 'date') {
    date = t.value
    render()
  }
  if (t.id === 'space') {
    localStorage.salesSpace = t.value
    location.reload()
  }
  if (t.id === 'file' && t.files.length) {
    const file = t.files[0]
    if (file.size > 800000 || !/\.(txt|md)$/i.test(file.name)) return notify('请使用 800 KB 以内的 TXT 或 MD')
    if (form.elements.content.value && !confirm('替换当前正文？')) return
    const target = form.elements.content
    try {
      const content = await file.text()
      if (!target.isConnected) return
      if (content.length > 200000) return notify('请将文档拆分到 20 万字以内')
      target.value = content
      if (!form.elements.title.value) form.elements.title.value = file.name.replace(/\.[^.]+$/, '')
    } catch {
      notify('文件读取失败，请重新选择')
    }
  }
})
window.addEventListener('focus', () => {
  if (!dialog.open && state && !$('#query')?.matches(':focus')) refresh().catch((e) => notify(e.message))
})
refresh().catch((e) => (page.textContent = e.message))
