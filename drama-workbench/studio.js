/** Single-owner studio. Editors operate on detached drafts until a versioned save succeeds. */
import {
  project,
  episode,
  shot,
  split,
  prompts,
  workflows,
  positive,
  formats,
  aspects,
  stages,
  frames,
  moves,
  routes,
} from './model.mjs'
import { createFinish } from './finish.js'
import { createArt } from './art.js'
import { zh, sample } from './zh.mjs'

const $ = (selector) => document.querySelector(selector)
const modal = $('dialog')
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const t = (key) => (Object.hasOwn(zh, key) ? zh[key] : key)
const paths = {
  finish: 'M3 6h18M3 12h18M3 18h18M7 3v6M16 9v6M10 15v6',
  video: 'M3 5h12v14H3zM15 10l6-4v12l-6-4z',
  art: 'M3 20l5-1L21 6l-3-3L5 16zM13 8l3 3M6 2v8M2 6h8M18 15v7m-3-3h6',
  brand: 'M3 6h18v14H3zM3 10h18M3 6l16-4M9 6l3 4m3-4 3 4m-8 3 5 2-5 2z',
  home: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  outline: 'M5 19l1-5L17 3l4 4-11 11zM14 6l4 4M4 22h16',
  episodes: 'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h4',
  characters: 'M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 21a8 7 0 0 1 16 0M17 4a5 5 0 0 1 0 8M19 15q3 1 3 5',
  scenes: 'M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M17 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
  shots: 'M2 5h20v14H2zM2 9h20M2 15h20M7 5v4m5-4v4m5-4v4M7 15v4m5-4v4m5-4v4',
  ai: 'M10 3q1 9 9 10-8 1-9 9-1-8-8-9 7-1 8-10M19 2v6m-3-3h6',
  export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  add: 'M12 5v14M5 12h14',
  theme: 'M21 15a9 9 0 0 1-12-12 9 9 0 1 0 12 12',
  close: 'M6 6l12 12M6 18L18 6',
  right: 'M9 6l6 6-6 6',
  library: 'M2 6h8l2 2h10v12H2z',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
}
const icon = (key) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[key]}"/></svg>`
const btn = (action, label, cls = '', glyph = '', disabled = false) =>
  `<button type="button" data-action="${action}" class="${cls}" ${disabled ? 'disabled' : ''} aria-label="${esc(t(label))}">${glyph ? icon(glyph) : ''}${cls.includes('square') ? '' : esc(t(label))}</button>`
const plus = (action, label) => btn(action, label, 'primary', 'add')
const ai = (task) => btn('ai:' + task, task === 'shots' ? 'aiSplit' : 'ai', 'accent', 'ai')
const num = (n) => String(n + 1).padStart(2, '0')
const epLabel = (i) => t('episodeLabel').replace('{n}', num(i))
const duration = (e) => e.shots.reduce((sum, s) => sum + s.seconds, 0)
const pill = (value) => `<span class="pill">${esc(value)}</span>`
const options = (values, selected) =>
  values
    .map((v) => {
      const [key, label] = Array.isArray(v) ? v : [v, v]
      return `<option value="${esc(key)}" ${key === selected ? 'selected' : ''}>${esc(label)}</option>`
    })
    .join('')
const select = (key, label, values, selected) =>
  `<label>${t(label)}<select name="${key}">${options(values, selected)}</select></label>`
const field = (key, label, value = '', rows = 0, hint = '', max = 8000) =>
  `<label>${t(label)}${
    rows
      ? `<textarea name="${key}" rows="${rows}" maxlength="${max}" placeholder="${esc(t(hint))}">${esc(value)}</textarea>`
      : `<input name="${key}" value="${esc(value)}" maxlength="${max}" ${['title', 'name', 'node'].includes(key) ? 'required pattern=".*\\S.*"' : ''}>`
  }</label>`
const numeric = (key, label, value, max) =>
  `<label>${t(label)}<input type="number" required name="${key}" min="1" max="${max}" value="${value}"></label>`
const pair = (...fields) => '<div class="pair">' + fields.join('') + '</div>'
const empty = (label, actions = '') => `<div class="empty"><p>${t(label)}</p>${actions}</div>`
const headings = (title, actions = '') =>
  `<div class="line"><h2>${esc(t(title))}</h2><div class="actions">${actions}</div></div>`
const nav = ['home', 'outline', 'episodes', 'characters', 'scenes', 'shots', 'art', 'video', 'finish']
let page = 'library',
  projects = [],
  record,
  p,
  ep,
  models,
  selection,
  busy = false,
  dirty = false,
  timer
let submit, cancelRequest
const ui = {
  $,
  modal,
  t,
  esc,
  btn,
  icon,
  select,
  field,
  pair,
  dialog,
  headings,
  pill,
  empty,
  api,
  notify,
  render,
  read,
  picker,
  current: () => ({ p, ep, record, page, busy }),
}
const finish = createFinish(ui)
const art = createArt({ ...ui, notifyClips: finish.notifyClips })
function notify(message) {
  clearTimeout(timer)
  $('output').textContent = message
  timer = setTimeout(() => {
    $('output').textContent = ''
  }, 3000)
}
async function api(data, signal) {
  const res = await fetch('/studio-api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-studio': '1' },
    body: JSON.stringify(data),
    signal,
  })
  if ([401, 403].includes(res.status)) throw new Error('login')
  const result = await res.json()
  if (!res.ok || result.error) throw new Error(result.error || 'offline')
  return result
}
async function activate(row, destination, selected) {
  record = row
  p = row.data
  ep = p.episodes.find((e) => e.id === selected) ?? p.episodes[0]
  page = destination
  finish.reset(row.id)
  await art.load(row.id)
  if (page === 'finish') await finish.load(row.id)
  render()
}
async function save(data, destination = page, selected = ep?.id, create = false) {
  const row = await api(
    create ? { op: 'create', data } : { op: 'save', id: record.id, version: record.version, data },
  )
  modal.close()
  dirty = false
  await activate(row, destination, selected)
  notify(t('saved'))
}
async function library(restore = false) {
  const result = await api({ op: 'list' })
  projects = result.projects
  models = result.models
  selection = models[0].provider + '/' + models[0].model
  record = p = ep = undefined
  finish.reset()
  await art.load()
  page = 'library'
  if (restore) {
    const query = new URLSearchParams(location.search)
    const id = query.get('project')
    const view = query.get('view')
    if (projects.some((item) => item.id === id)) {
      const row = await api({ op: 'read', id })
      if (view === 'masters') return openExports(row)
      return activate(row, nav.includes(view) ? view : 'home')
    }
  }
  const compare = restore && new URLSearchParams(location.search).get('compare')
  render()
  if (compare) await compareMovies(compare.split(','))
}
/** Compare two ready exports on the shorter timeline. Only one soundtrack is audible. */
async function compareMovies(pairIds) {
  const movies = (
    await Promise.all(
      projects
        .filter((row) => row.exports)
        .map(async (row) => {
          const { masters } = await api({ op: 'postState', id: row.id })
          return masters
            .filter((m) => m.state === 'ready' && m.mime === 'video/mp4')
            .map((m) => ({
              uid: m.uid,
              project: row.id,
              title: row.title,
              created: m.created,
            }))
        }),
    )
  )
    .flat()
    .sort((a, b) => b.created - a.created)
  if (movies.length < 2) return notify(t('compareNeedTwo'))
  const latest = movies[0]
  const other = movies.find((m) => m.project !== latest.project) || movies[1]
  const ids = pairIds || [other.uid, latest.uid]
  if (ids.length !== 2 || ids[0] === ids[1] || ids.some((id) => !movies.some((m) => m.uid === id)))
    return notify(t('compareMissing'))
  const choices = movies.map((m) => [m.uid, m.title + ' · ' + new Date(m.created).toLocaleString('zh-CN')])
  modal.innerHTML = `<section class="comparison"><div class="line"><h2>${t('compare')}</h2>${btn('close', 'close', 'square', 'close')}</div>
   <div class="compare-grid">${['A', 'B']
     .map(
       (side, i) => `<div>
   <strong></strong>${select('side' + side, 'compare' + side, choices, ids[i])}
   <video playsinline preload="auto" aria-label="${t('compare' + side)}"></video>
   <button type="button" data-listen>${t('listen' + side)}</button></div>`,
     )
     .join('')}</div>
   <div class="compare-controls"><button type="button" class="primary" disabled>${t('comparePlay')}</button>
   <input aria-label="${t('compareSeek')}" type="range" min="0" max="0" step="0.01" value="0" disabled><small></small></div>
   <div role="alert"></div></section>`
  modal.classList.add('compare-view')
  const videos = [...modal.querySelectorAll('video')]
  const [a, b] = videos
  const menus = [...modal.querySelectorAll('select')]
  const sounds = [...modal.querySelectorAll('[data-listen]')]
  const play = modal.querySelector('.compare-controls button')
  const seek = modal.querySelector('input')
  const stamp = modal.querySelector('small')
  const warning = modal.querySelector('[role=alert]')
  let frame,
    attempt = 0
  function listen(index) {
    videos.forEach((v, i) => {
      v.muted = i !== index
      sounds[i].setAttribute('aria-pressed', String(i === index))
    })
  }
  function display(time) {
    seek.value = String(time)
    stamp.textContent = time.toFixed(1) + ' / ' + Number(seek.max).toFixed(1) + ' ' + t('sec')
  }
  function pause() {
    attempt++
    cancelAnimationFrame(frame)
    for (const video of videos) video.pause()
    play.textContent = t('comparePlay')
  }
  function jump(time) {
    for (const video of videos) video.currentTime = time
    display(time)
  }
  function tick() {
    if (a.ended || b.ended || a.currentTime >= Number(seek.max)) {
      pause()
      jump(Number(seek.max))
      return
    }
    if (!b.seeking && Math.abs(b.currentTime - a.currentTime) > 0.1) b.currentTime = a.currentTime
    display(a.currentTime)
    frame = requestAnimationFrame(tick)
  }
  function fail() {
    pause()
    warning.textContent = t('compareFailed')
  }
  play.onclick = async () => {
    if (!a.paused || !b.paused) return pause()
    if (a.currentTime >= Number(seek.max) - 0.01) jump(0)
    const request = ++attempt
    play.textContent = t('comparePause')
    try {
      await Promise.all(videos.map((v) => v.play()))
      if (request === attempt) tick()
    } catch (error) {
      if (request === attempt) fail()
    }
  }
  seek.oninput = () => jump(Number(seek.value))
  function change() {
    pause()
    warning.textContent = ''
    play.disabled = seek.disabled = true
    seek.max = '0'
    display(0)
    menus.forEach((menu, i) => {
      for (const option of menu.options) option.disabled = option.value === menus[1 - i].value
      menu.closest('div').querySelector('strong').textContent = movies.find((m) => m.uid === menu.value).title
      videos[i].src = '/studio-master?id=' + encodeURIComponent(menu.value)
    })
    history.replaceState(null, '', '/?compare=' + menus.map((m) => m.value).join(','))
  }
  videos.forEach((v, i) => {
    menus[i].onchange = change
    sounds[i].onclick = () => listen(i)
    v.onerror = fail
    v.onloadedmetadata = () => {
      if (videos.every((video) => video.readyState >= 1 && Number.isFinite(video.duration))) {
        seek.max = String(Math.min(a.duration, b.duration))
        display(0)
        play.disabled = seek.disabled = false
      }
    }
  })
  modal.addEventListener(
    'close',
    () => {
      pause()
      modal.classList.remove('compare-view')
      for (const video of videos) {
        video.removeAttribute('src')
        video.load()
      }
      history.replaceState(null, '', '/')
    },
    { once: true },
  )
  listen(1)
  change()
  modal.showModal()
}

async function openExports(row) {
  await activate(row, 'finish')
  return finish.action('mixTab', 'masters')
}
function shelf() {
  return `<div class="hero"><div><span class="eyebrow">${t('studio')}</span><h1>${t('blank')}</h1>
    <p>${t('intro')}</p><div class="actions">${plus('new', 'add')}${btn('import', 'restore', 'glass')}</div></div></div>
    ${headings('projects', (projects.reduce((n, row) => n + row.exports, 0) >= 2 ? btn('compare', 'compare', 'accent', 'video') : '') + btn('library', 'refreshArt') + (projects.length ? btn('sample', 'sample') : ''))}
    ${
      projects.length
        ? ''
        : `<section class="paper demo"><div class="strip">${pill(t('example'))}</div><div class="grow">
      <h3>${esc(sample().title)}</h3><small>${t('demoHint')}</small></div>${btn('sample', 'sample', 'accent', 'right')}</section>`
    }
    <section class="cards">${projects
      .map(
        (r) => `<article class="project-card"><button class="book" data-action="open:${r.id}">
      <div class="strip">${icon('brand')} ${esc(r.format)}</div><h3>${esc(r.title)}</h3>
      <small>${r.episodes} ${t('episodeUnit')} &nbsp; · &nbsp; ${new Date(r.updated).toLocaleString('zh-CN')}</small>
       <small>${t('countPictures')} ${r.images} · ${t('countVideos')} ${r.videos} · ${t('countExports')} ${r.exports}</small></button>
       ${r.exports ? btn('exports:' + r.id, 'openMasters', 'accent', 'finish') : ''}</article>`,
      )
      .join('')}</section>`
}
function episodeRows() {
  return (
    headings('all', plus('episode', 'newEpisode')) +
    (p.episodes.length
      ? '<section class="rows">' +
        p.episodes
          .map(
            (e, i) => `<article class="row"><span class="index">${num(i)}</span>
      <div class="grow"><h3>${esc(e.title)} ${pill(e.stage)}</h3><small>${esc(e.summary || t('noSummary'))}</small></div>
      <small>${e.shots.length} ${t('shot')} · ${duration(e)} ${t('sec')}</small>
      <div class="actions">${btn('go:' + e.id, 'openScript')}${btn('board:' + e.id, 'detail', 'soft', 'shots')}</div></article>`,
          )
          .join('') +
        '</section>'
      : empty('emptyEpisode'))
  )
}
function overview() {
  return (
    `<div class="hero"><div><span class="eyebrow">${esc([p.format, p.genre, p.aspect].filter(Boolean).join('　/　'))}</span>
    <h1>${esc(p.title)}</h1><p>${esc(p.outline || t('noIdea'))}</p><div class="actions">
    ${ep ? btn('nav:episodes', 'next', 'primary', 'outline') : plus('episode', 'newEpisode')}${btn('edit', 'rename', 'glass')}</div></div></div>
    <section class="stats">${[
      ['epCount', p.episodes.length + ' / ' + p.count, 'episodes'],
      ['characters', p.characters.length, 'characters'],
      ['scenes', p.scenes.length, 'scenes'],
      ['shots', p.episodes.reduce((sum, e) => sum + e.shots.length, 0), 'shots'],
    ]
      .map(
        ([key, value, glyph]) =>
          `<button data-action="nav:${glyph}">${icon(glyph)}<span>${t(key)}</span><strong>${value}</strong></button>`,
      )
      .join('')}</section>` + episodeRows()
  )
}
function plan() {
  return (
    headings('outline', btn('edit', 'plan', 'primary', 'outline') + ai('outline')) +
    `<article class="paper"><h2>${esc(p.title)}</h2><div class="actions">${[p.format, p.genre, p.aspect, p.count + t('episodeUnit'), p.duration + t('sec'), p.route].filter(Boolean).map(pill).join('')}</div>
    <h4>${t('style')}</h4><pre>${esc(p.style || t('empty'))}</pre><h4>${t('idea')}</h4><pre>${esc(p.outline || t('noIdea'))}</pre></article>`
  )
}
function picker() {
  return select(
    'episode',
    'current',
    p.episodes.map((e, i) => [e.id, epLabel(i) + ' · ' + e.title]),
    ep?.id,
  )
}
function refs(id) {
  return p.episodes
    .flatMap((e) => e.shots)
    .filter((s) => (page === 'characters' ? s.cast.includes(id) : s.scene === id)).length
}
function assets() {
  return (
    headings(page, plus('asset', page === 'characters' ? 'createPerson' : 'createScene') + ai(page)) +
    (ep ? picker() : '') +
    (p[page].length
      ? `<section class="cards">${p[page]
          .map(
            (a) => `<article class="card">
    <div class="line"><span class="badge">${icon(page)}</span>${btn('asset:' + a.id, 'modify')}</div>
    <h2>${esc(a.name)}</h2>${art.controls(a.id)}<pre>${esc(a.notes)}</pre><h4>${t(page === 'characters' ? 'look' : 'design')}</h4>
    <pre>${esc(a.visual || t('empty'))}</pre><small>${t('references')} · ${refs(a.id)}</small></article>`,
          )
          .join('')}</section>`
      : empty('emptyAsset'))
  )
}
function scriptPage() {
  return (
    headings(page, plus('episode', 'newEpisode')) +
    (ep
      ? picker() +
        `<article class="paper">${headings(ep.title, btn('episode:' + ep.id, 'openScript', 'primary', 'outline') + ai('script') + btn('nav:shots', 'shots', 'soft', 'shots'))}
    ${pill(ep.stage)} <small>${ep.script.length} ${t('chars')}</small><h4>${t('summary')}</h4><pre>${esc(ep.summary || t('noSummary'))}</pre>
    <h4>${t('script')}</h4><pre class="script">${esc(ep.script || t('scriptHint'))}</pre></article>`
      : empty('emptyEpisode'))
  )
}
function shotView(s, i, controls) {
  const labels = [...p.scenes.filter((a) => a.id === s.scene), ...p.characters.filter((a) => s.cast.includes(a.id))]
  return `<article class="row shot"><span class="index">${num(i)}</span>${controls ? art.controls(s.id) : ''}<div class="grow">
    <div class="actions">${[s.frame, s.move, s.seconds + t('sec'), ...labels.map((a) => a.name)].map(pill).join('')}</div>
    <pre>${esc(s.description)}</pre><pre class="spoken">${esc(s.dialogue)}</pre>
    <details><summary>${t('shotText')}</summary><pre>${esc(positive(p, s))}</pre></details>${controls ? art.video.controls('shots/' + ep.id + '/' + s.id) : ''}</div>
    ${controls ? `<div class="actions">${btn('up:' + s.id, 'up', 'square', 'up', !i)}${btn('down:' + s.id, 'down', 'square', 'down', i === ep.shots.length - 1)}${btn('shot:' + s.id, 'modify')}</div>` : ''}</article>`
}
function board() {
  if (!ep) return headings('shots') + empty('emptyEpisode', plus('episode', 'newEpisode'))
  return (
    headings('shots', plus('shot', 'newShot') + btn('split', 'split') + ai('shots')) +
    picker() +
    `<div class="line"><small>${ep.shots.length} ${t('shot')}　·　${t('total')} ${duration(ep)} / ${p.duration} ${t('sec')}</small>${ep.shots.length ? '<div class="actions">' + btn('batch', 'batch', 'accent', 'art') + btn('vBatch', 'filmBatch', 'primary', 'video') + '</div>' : ''}</div>` +
    (ep.shots.length
      ? '<section class="rows">' + ep.shots.map((s, i) => shotView(s, i, true)).join('') + '</section>'
      : empty('emptyShot'))
  )
}
function render(keepPosition = false) {
  const view = page === 'finish' && finish.showingMasters() ? 'masters' : page
  const href = record ? '/?project=' + record.id + '&view=' + view : '/'
  if (location.pathname + location.search !== href) history.replaceState(null, '', href)
  const content = {
    library: shelf,
    home: overview,
    outline: plan,
    characters: assets,
    scenes: assets,
    episodes: scriptPage,
    shots: board,
    art: art.studio,
    video: art.video.studio,
    finish: finish.studio,
  }[page]()
  $('#app').innerHTML =
    `<aside><div class="brand"><span>${icon('brand')}</span>${t('brand')}<small>${t('subtitle')}</small></div>
    ${btn('library', 'library', page === 'library' ? 'active' : '', 'library')}
    ${p ? `<h4>${t('tools')}</h4><nav>${nav.map((key) => btn('nav:' + key, key, page === key ? 'active' : '', key)).join('')}</nav>` : ''}
    <footer><span class="dot"></span>${t('personal')} · ${t('local')}</footer></aside>
    <main><header><div class="crumb">${p ? '<span>' + esc(p.title) + '</span>' + icon('right') : ''}<span>${t(page)}</span></div>
    <div class="actions">${p ? (art.count() ? btn('nav:art', t('art') + ' · ' + art.count(), 'accent', 'art') : '') + btn('export', 'export', 'square', 'export') : ''}${btn('theme', 'theme', 'square', 'theme')}</div></header>
    <div id="error" role="alert"></div>${p && art.warning() ? '<div role="alert">' + art.warning() + btn('refresh', 'refreshArt') + '</div>' : ''}<div class="body">${content}</div></main>`
  if (!keepPosition) window.scrollTo(0, 0)
}

function dialog(title, body, action, handler, extra = '', editing = false) {
  dirty = false
  submit = handler
  modal.innerHTML = `<form><header><h2>${esc(t(title))}</h2>${btn('close', 'close', 'square', 'close')}</header>
    <section class="fields">${body}</section><div role="alert"></div><footer>${extra}<span class="grow"></span>
    ${btn('close', 'cancel')}<button class="primary" type="submit">${t(action)}</button></footer></form>`
  if (!modal.open) modal.showModal()
  modal.querySelector('form').oninput = () => {
    dirty = editing
  }
  modal.querySelector('input,textarea,select')?.focus()
}
function close() {
  if (dirty && !confirm(t('discard'))) return
  cancelRequest?.abort()
  dirty = false
  modal.close()
}
modal.onclose = () => {
  if (!modal.open) {
    dirty = false
    submit = undefined
    modal.replaceChildren()
  }
}
modal.oncancel = (event) => {
  event.preventDefault()
  if (!busy || cancelRequest) close()
}
window.onbeforeunload = (event) => {
  if (dirty || (busy && !cancelRequest)) {
    event.preventDefault()
    event.returnValue = true
  }
}
function editProject(fresh) {
  const data = fresh ? project() : structuredClone(p)
  dialog(
    fresh ? 'add' : 'rename',
    field('title', 'title', data.title, 0, '', 100) +
      pair(select('format', 'format', formats, data.format), select('aspect', 'aspect', aspects, data.aspect)) +
      pair(numeric('count', 'count', data.count, 999), numeric('duration', 'duration', data.duration, 7200)) +
      pair(field('genre', 'genre', data.genre), select('route', 'route', routes, data.route)) +
      field('style', 'style', data.style, 2) +
      field('outline', 'idea', data.outline, 6, 'noIdea', 50000),
    fresh ? 'create' : 'save',
    (f) => save({ ...data, ...f, count: +f.count, duration: +f.duration }, fresh ? 'home' : page, ep?.id, fresh),
    fresh ? '' : btn('deleteProject', 'delete', 'danger'),
    true,
  )
}
function editor(type, id) {
  const list = type === 'episode' ? p.episodes : type === 'shot' ? ep.shots : p[page]
  const item =
    list.find((x) => x.id === id) ??
    (type === 'episode'
      ? episode()
      : type === 'shot'
        ? shot()
        : { id: crypto.randomUUID(), name: '', notes: '', visual: '' })
  const collectionOf = (data) =>
    type === 'episode'
      ? data.episodes
      : type === 'shot'
        ? data.episodes.find((e) => e.id === ep.id).shots
        : data[page]
  let form, label
  if (type === 'episode') {
    label = id ? 'openScript' : 'newEpisode'
    form =
      pair(
        field('title', 'epTitle', id ? item.title : '', 0, '', 100),
        select('stage', 'stage', stages, item.stage),
      ) +
      field('summary', 'summary', item.summary, 2) +
      field('script', 'script', item.script, 14, 'scriptHint', 100000)
  } else if (type === 'asset') {
    const person = page === 'characters'
    label = person ? 'character' : 'scene'
    form =
      field('name', 'name', item.name, 0, '', 100) +
      field('notes', person ? 'bio' : 'location', item.notes, 5) +
      field('visual', person ? 'look' : 'design', item.visual, 4)
  } else {
    label = 'shot'
    form =
      pair(select('frame', 'frame', frames, item.frame), select('move', 'move', moves, item.move)) +
      pair(
        numeric('seconds', 'seconds', item.seconds, 600),
        select('scene', 'scene', [['', t('none')], ...p.scenes.map((a) => [a.id, a.name])], item.scene),
      ) +
      `<fieldset><legend>${t('cast')}</legend>${
        p.characters
          .map(
            (a) =>
              `<label><input type="checkbox" name="cast" value="${a.id}" ${item.cast.includes(a.id) ? 'checked' : ''}>${esc(a.name)}</label>`,
          )
          .join('') || t('noAssets')
      }</fieldset>` +
      field('description', 'description', item.description, 3) +
      field('dialogue', 'dialogue', item.dialogue, 2) +
      field('prompt', 'prompt', item.prompt, 2)
  }
  dialog(
    label,
    form,
    'save',
    (f, fields) => {
      if (type === 'shot') {
        if (!f.description.trim() && !f.dialogue.trim()) throw new Error('missing')
        f.seconds = +f.seconds
        f.cast = fields.getAll('cast')
      }
      const next = { ...item, ...f }
      const updated = structuredClone(p)
      const collection = collectionOf(updated)
      if (id) collection[collection.findIndex((x) => x.id === id)] = next
      else collection.push(next)
      return save(updated, type === 'episode' ? 'episodes' : page, type === 'episode' ? item.id : ep?.id)
    },
    id ? btn('delete', 'delete', 'danger') : '',
    true,
  )
  if (id)
    modal.querySelector('[data-action=delete]').onclick = () =>
      run(async () => {
        if (type === 'asset' && refs(id)) throw new Error('used')
        if (!confirm(t('irreversible'))) return
        const data = structuredClone(p)
        const target = collectionOf(data)
        target.splice(
          target.findIndex((x) => x.id === id),
          1,
        )
        await save(data)
      })
}
function preview(shots) {
  if (!shots.length) throw new Error('noScript')
  const commit = (replace) => {
    const data = structuredClone(p)
    const e = data.episodes.find((x) => x.id === ep.id)
    e.shots = replace ? shots : [...ep.shots, ...shots]
    return save(data, 'shots')
  }
  dialog(
    'preview',
    '<div class="rows">' + shots.map((s, i) => shotView(s, i, false)).join('') + '</div>',
    'append',
    () => commit(false),
    ep.shots.length ? btn('replace', 'replace', 'danger') : '',
  )
  const replace = modal.querySelector('[data-action=replace]')
  if (replace) replace.onclick = () => run(() => confirm(t('replaceShots')) && commit(true))
}
function assistant(task) {
  if (task === 'shots' && !ep.script.trim()) throw new Error('noScript')
  const label = {
    shots: 'aiSplit',
    outline: 'aiOutline',
    script: 'aiScript',
    characters: 'aiCharacters',
    scenes: 'aiScenes',
  }[task]
  dialog(
    label,
    select(
      'selection',
      'request',
      models.map((x) => [x.provider + '/' + x.model, x.model + ' · ' + x.provider]),
      selection,
    ) +
      field('instruction', 'instruction', '', 5, 'promptHint', 2000) +
      `<small>${t('send')}</small>`,
    'generate',
    async (f) => {
      const controller = new AbortController()
      cancelRequest = controller
      selection = f.selection
      const { value } = await api(
        { op: 'draft', task, id: record.id, version: record.version, episode: ep?.id ?? '', ...f },
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (task === 'shots') return preview(value)
      const text = typeof value === 'string'
      const body = text
        ? field('value', task === 'script' ? 'script' : 'idea', value, 16, '', 100000) +
          `<small>${t('confirmText')}</small>`
        : value
            .map(
              (x) =>
                `<article><h3>${esc(x.name)}</h3><pre>${esc(x.notes)}</pre><pre>${esc(x.visual)}</pre></article>`,
            )
            .join('')
      dialog(
        'result',
        body,
        'apply',
        (form) => {
          const data = structuredClone(p)
          if (task === 'outline') data.outline = form.value
          else if (task === 'script')
            Object.assign(
              data.episodes.find((x) => x.id === ep.id),
              { script: form.value, stage: stages[1] },
            )
          else data[task].push(...value)
          return save(data)
        },
        '',
        true,
      )
    },
  )
}
function markdown() {
  const notes = [p.title, p.format, p.genre, p.aspect, p.outline, p.style]
  for (const key of ['characters', 'scenes']) {
    notes.push('## ' + t(key))
    for (const item of p[key]) notes.push('### ' + item.name, item.notes, item.visual)
  }
  p.episodes.forEach((e, i) => {
    notes.push('## ' + epLabel(i) + ' ' + e.title, e.summary, e.script)
    e.shots.forEach((s, j) =>
      notes.push('### ' + t('shot') + ' ' + num(j) + ' · ' + s.seconds + t('sec'), positive(p, s), s.dialogue),
    )
  })
  return notes.join('\n\n')
}
function download(value, ext) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(
    new Blob([ext === 'md' ? value : JSON.stringify(value, null, 2)], { type: 'application/octet-stream' }),
  )
  a.download = p.title + '-' + Date.now() + '.' + ext
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  modal.close()
}
async function read(file) {
  if (!file?.size || file.size > 8388608) throw new Error('invalidFile')
  try {
    return JSON.parse(await file.text())
  } catch {
    throw new Error('invalidFile')
  }
}
const fileInput = (label) => `<label>${t(label)}<input type="file" name="file" accept=".json"></label>`
function exportDialog() {
  const selected = page === 'shots' && ep?.shots.length ? (p.route === routes[0] ? 'cloud' : 'comfy') : 'backup'
  dialog(
    'export',
    select(
      'kind',
      'export',
      ['backup', 'markdown', 'cloud', 'comfy'].map((k) => [k, t(k)]),
      selected,
    ) +
      `<div id="exportEpisode">${ep ? picker() : t('noShots')}</div><div id="workflow">${fileInput('template')}${field('node', 'node', '', 0, '', 12)}</div>
    <small>${t('exportHint')}</small><small>${t('artBackup')}</small>`,
    'download',
    async (f) => {
      if (f.kind === 'backup') return download({ schema: 1, data: p }, 'json')
      if (f.kind === 'markdown') return download(markdown(), 'md')
      const e = p.episodes.find((e) => e.id === f.episode)
      if (!e?.shots.length) throw new Error('noShots')
      const records = prompts(p, e)
      if (f.kind === 'cloud') return download(records, 'json')
      const template = await read(f.file)
      if (f.file.size * records.length > 32000000) throw new Error('invalidFile')
      try {
        download(workflows(template, f.node, records), 'json')
      } catch {
        throw new Error('invalidNode')
      }
    },
  )
  const kind = modal.querySelector('[name=kind]')
  kind.onchange = () => {
    $('#workflow').hidden = kind.value !== 'comfy'
    $('#workflow input[name=node]').disabled = $('#workflow').hidden
    $('#exportEpisode').hidden = !['cloud', 'comfy'].includes(kind.value)
  }
  kind.onchange()
}
async function action(key, id) {
  switch (key) {
    case 'theme':
      document.body.classList.toggle('dark')
      return
    case 'library':
    case 'retry':
      return library()
    case 'new':
      return editProject(true)
    case 'edit':
      return editProject(false)
    case 'sample':
      return save(sample(), 'home', undefined, true)
    case 'compare':
      return compareMovies()
    case 'exports':
      return openExports(await api({ op: 'read', id }))
    case 'open':
      return activate(await api({ op: 'read', id }), 'home')
    case 'nav':
      if (id === 'finish') await finish.load(record.id)
      page = id
      break
    case 'go':
    case 'board':
      ep = p.episodes.find((e) => e.id === id)
      page = key === 'go' ? 'episodes' : 'shots'
      break
    case 'asset':
    case 'episode':
    case 'shot':
      return editor(key, id)
    case 'split':
      return preview(split(p, ep.script))
    case 'up':
    case 'down': {
      const data = structuredClone(p)
      const shots = data.episodes.find((x) => x.id === ep.id).shots
      const i = shots.findIndex((x) => x.id === id)
      shots.splice(i + (key === 'up' ? -1 : 1), 0, ...shots.splice(i, 1))
      return save(data)
    }
    case 'deleteProject':
      if (!confirm(p.title + ' · ' + t('irreversible'))) return
      await api({ op: 'delete', id: record.id, version: record.version })
      dirty = false
      modal.close()
      return library()
    case 'ai':
      return assistant(id)
    case 'export':
      return exportDialog()
    case 'import':
      return dialog('restore', fileInput('file'), 'copy', async (f) => {
        const backup = await read(f.file)
        if (backup?.schema !== 1) throw new Error('invalidFile')
        return save(backup.data, 'home', undefined, true)
      })
    default:
      if (key.startsWith('mix')) return finish.action(key, id)
      return art.action(key, id)
  }
  render()
}
async function run(fn) {
  if (busy) return
  busy = true
  const button = modal.open && modal.querySelector('[type=submit]')
  const original = button?.textContent
  const warning = modal.open ? modal.querySelector('[role=alert]') : $('#error')
  warning.textContent = ''
  try {
    const promise = fn()
    if (button?.isConnected) {
      button.disabled = true
      button.textContent = t(cancelRequest ? 'wait' : 'working')
      button.form.querySelector('section').inert = true
    }
    await promise
  } catch (error) {
    if (error.name !== 'AbortError')
      warning.textContent = Object.hasOwn(zh, error.message) ? t(error.message) : t('offline')
  } finally {
    if (button?.isConnected) {
      button.disabled = false
      button.textContent = original
      button.form.querySelector('section').inert = false
    }
    busy = false
    cancelRequest = undefined
  }
}
document.onclick = (event) => {
  const button = event.target.closest('[data-action]')
  if (!button || button.onclick) return
  const [key, id] = button.dataset.action.split(':')
  if (key === 'close') {
    if (!busy || cancelRequest) close()
  } else run(() => action(key, id))
}
document.onchange = (event) => {
  if (event.target.name === 'episode' && !modal.open && !busy) {
    ep = p.episodes.find((e) => e.id === event.target.value)
    render()
  }
}
modal.onsubmit = (event) => {
  event.preventDefault()
  const values = new FormData(event.target)
  run(() => submit(Object.fromEntries(values), values))
}
modal.onclick = (event) => {
  if (event.target === modal && (!busy || cancelRequest)) close()
}
$('#app').innerHTML = `<main><div id="error" role="alert"></div>${empty('loading', btn('retry', 'retry'))}</main>`
window.addEventListener('focus', () => {
  if (page === 'library' && !modal.open && !busy) run(() => library())
})
run(() => library(true))
