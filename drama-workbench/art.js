/** Browser-side gallery, batch selection and per-tab provider settings. */
import { subject, slots, direction } from './pictures.mjs'
import { createVideo } from './video.js'
import { mediaDefaults } from './model.mjs'

/** @param {object} ui Studio controls and active project reader.
 * @returns Picture controls bound to this studio tab.
 */
export function createArt(ui) {
  const {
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
    current,
    render,
    read,
  } = ui
  let clips = []
  let rows = [],
    settings,
    config,
    albumId,
    timer,
    sequence = 0,
    loadingError = false
  const url = (id, small = false) => '/studio-picture?id=' + id + (small ? '&small=1' : '')
  const image = (id, label) => `<img src="${url(id, true)}" alt="${esc(label)}" loading="lazy">`
  const pinned = (key) => rows.find((r) => r.target === key && r.pinned)
  const versions = (key) => rows.filter((r) => r.target === key)
  const ready = (key) => versions(key).filter((r) => r.state === 'ready')
  const pending = (item) => ['queued', 'running'].includes(item.state)
  const kind = (key) =>
    key.startsWith('characters/') ? 'portrait' : key.startsWith('scenes/') ? 'environment' : 'renderShot'
  const label = (key) => {
    const { p } = current()
    const item = subject(p, key)
    if (!item) return t('missing')
    if (item.name) return item.name
    const ep = p.episodes.find((e) => e.id === key.split('/')[1])
    return ep.title + ' · ' + t('shot') + ' ' + (ep.shots.indexOf(item) + 1)
  }
  const params = () => ({ id: current().record.id, version: current().record.version })
  const targetKey = (id) =>
    current().page === 'shots' ? 'shots/' + current().ep.id + '/' + id : current().page + '/' + id
  const video = createVideo(ui, {
    pending,
    pinned,
    label,
    image,
    params,
    change,
    clips: () => clips,
    settings: () => settings,
    key: () => config?.seedream.key ?? '',
    has: (uid) => rows.some((r) => r.uid === uid),
    apply: (result) => {
      reset(albumId)
      update(result)
      render(true)
    },
  })
  function defaults() {
    return {
      kind: mediaDefaults(current().p.route, settings.miniKeyed).image,
      minimax: { model: 'MiniMax-H3-Image' },
      seedream: { base: settings.arkBase, model: settings.arkModel, key: '', size: 'project' },
      basic: { base: settings.comfy, checkpoint: '' },
      cloud: { base: settings.base, model: settings.model, key: '', size: 'project' },
      comfy: { base: settings.comfy, positive: '6', output: '9', inputs: [] },
    }
  }
  function update(result) {
    clips = result.clips
    ui.notifyClips(clips)
    rows = result.pictures
    settings = result.settings
    loadingError = false
    clearTimeout(timer)
    if (rows.some(pending) || clips.some(pending)) timer = setTimeout(poll, 1750)
  }
  async function poll() {
    const seq = sequence
    if (current().busy || modal.open) {
      timer = setTimeout(poll, 1500)
      return
    }
    try {
      const result = await api({ op: 'album', id: albumId })
      if (seq !== sequence) return
      if (current().busy || modal.open) {
        timer = setTimeout(poll, 1500)
        return
      }
      const changed =
        JSON.stringify(rows) !== JSON.stringify(result.pictures) ||
        JSON.stringify(clips) !== JSON.stringify(result.clips)
      update(result)
      if (changed && ['art', 'shots', 'characters', 'scenes', 'video'].includes(current().page)) render(true)
    } catch {
      if (seq === sequence) {
        loadingError = true
        if (!modal.open && !current().busy) render(true)
      }
    }
  }
  function reset(id) {
    sequence++
    clearTimeout(timer)
    if (albumId !== id) {
      config = undefined
      clips = []
      settings = undefined
      video.reset()
      rows = []
    }
    albumId = id
  }
  async function load(id) {
    reset(id)
    if (!id) return
    try {
      update(await api({ op: 'album', id }))
    } catch {
      loadingError = true
    }
  }
  async function change(data, message) {
    const result = await api({ ...params(), ...data })
    reset(albumId)
    update(result)
    modal.close()
    render(true)
    if (message) notify(t(message))
  }
  function setup() {
    const saved = config ?? defaults()
    const { cloud, comfy, seedream, basic } = saved
    const body =
      select(
        'provider',
        'drawProvider',
        [
          ['seedream', t('ark')],
          ['minimax', t('miniImage')],
          ['basic', t('comfyBasic')],
          ['comfy', t('comfyCustom')],
          ['cloud', t('cloudCompatible')],
        ],
        saved.kind,
      ) +
      `<div data-engine="seedream"><small>${esc(seedream.base)}</small>
        ${field('arkModel', 'arkModel', seedream.model)}
        <label>${t('arkKey')}<input name="arkKey" type="password" autocomplete="off" maxlength="4096"></label>
        ${settings.arkKeyed ? '<small>' + t('savedKey') + '</small>' : ''}
        ${select('arkSize', 'sizeDraw', [['project', t('arkSize')], '1K', '1.5K', '2K'], seedream.size)}
        <small>${t('arkHelp')}</small></div>
      <div data-engine="minimax">
        ${select('miniModel', 'cloudModel', ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'], saved.minimax.model)}
        <small>${t(settings.miniKeyed ? 'miniReady' : 'miniKey')}</small>
        <small>${t('miniImageHelp')}</small>
      </div>
      <div data-engine="basic">${field('basicBase', 'comfyUrl', basic.base)}
        <div class="actions">${btn('fetchModels', 'fetchModels')}</div>
        <div data-checkpoint>${field('checkpoint', 'checkpoint', basic.checkpoint)}</div>
        <small>${t('basicHelp')}</small></div>` +
      `<div data-engine="cloud">${field('base', 'cloudBase', cloud.base)}
      ${pair(field('model', 'cloudModel', cloud.model), select('size', 'sizeDraw', [['project', t('projectSize')], ['auto', t('automatic')], '1024x1024', '1536x1024', '1024x1536'], cloud.size))}
      <label>${t('cloudKey')}<input name="key" type="password" autocomplete="off" maxlength="4096"></label>
      <small data-secret></small></div>
      <div data-engine="comfy">${field('local', 'comfyUrl', comfy.base)}
      <label>${t('template')}<input type="file" accept=".json" name="workflow"></label>
      ${comfy.filename ? '<small>' + t('workflowReady') + ' · ' + esc(comfy.filename) + '</small>' : ''}
      ${pair(field('positive', 'node', comfy.positive), field('output', 'outputNode', comfy.output))}
      ${field('inputs', 'refNodes', comfy.inputs.join(','))}
      <small>${t('comfyHelp')}</small></div><small>${t('volatile')}</small>`
    dialog(
      'drawing',
      body,
      'applySettings',
      async (f) => {
        const next = { ...saved, kind: f.provider }
        if (f.provider === 'minimax') {
          if (!settings.miniKeyed) throw new Error('miniKey')
          next.minimax = { model: f.miniModel }
        } else if (f.provider === 'seedream') {
          if (!f.arkKey.trim() && !settings.arkKeyed) throw new Error('noKey')
          if (!f.arkModel.trim()) throw new Error('imageConfig')
          next.seedream = {
            base: settings.arkBase,
            key: f.arkKey.trim(),
            model: f.arkModel.trim(),
            size: f.arkSize,
          }
        } else if (f.provider === 'basic') {
          if (
            !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(f.basicBase.trim()) ||
            !f.checkpoint.trim()
          )
            throw new Error('imageConfig')
          next.basic = { base: f.basicBase.trim(), checkpoint: f.checkpoint.trim() }
        } else if (f.provider === 'cloud') {
          const base = f.base.trim().replace(/\/+$/, '')
          if (!URL.canParse(base)) throw new Error('imageConfig')
          const location = new URL(base)
          if (
            (location.protocol !== 'https:' &&
              !(
                location.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
              )) ||
            !f.model.trim() ||
            location.username ||
            location.password ||
            location.search ||
            location.hash
          )
            throw new Error('imageConfig')
          if (!f.key.trim() && !(settings.keyed && base === settings.base)) throw new Error('noKey')
          next.cloud = { base, key: f.key.trim(), model: f.model.trim(), size: f.size }
        } else {
          const graph = f.workflow?.size ? await read(f.workflow) : comfy.graph
          if (!graph) throw new Error('noWorkflow')
          const positive = f.positive.trim(),
            output = f.output.trim()
          const inputs = f.inputs
            .split(/[,，]/)
            .map((v) => v.trim())
            .filter(Boolean)
          if (
            !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(f.local.trim()) ||
            graph[positive]?.class_type !== 'CLIPTextEncode' ||
            !['SaveImage', 'PreviewImage'].includes(graph[output]?.class_type) ||
            inputs.some((id) => graph[id]?.class_type !== 'LoadImage')
          )
            throw new Error('imageConfig')
          next.comfy = {
            base: f.local.trim(),
            graph,
            positive,
            output,
            inputs,
            filename: f.workflow?.name || comfy.filename,
          }
        }
        config = next
        modal.close()
        render(true)
        notify(t('settingsSaved'))
      },
      '',
      true,
    )
    const form = modal.querySelector('form').elements
    form.key.value = cloud.key
    form.arkKey.value = seedream.key
    const sync = () => {
      for (const area of modal.querySelectorAll('[data-engine]')) {
        area.hidden = area.dataset.engine !== form.provider.value
        for (const control of area.querySelectorAll('input,select')) control.disabled = area.hidden
      }
      $('[data-secret]').textContent =
        settings.keyed && form.base.value === settings.base ? t('savedKey') : t('sameKey')
    }
    form.provider.onchange = sync
    form.base.oninput = () => {
      form.key.value = ''
      sync()
    }
    sync()
  }
  function status(row) {
    return `<div class="actions">${pill(t(row.state === 'ready' ? (row.pinned ? 'picked' : 'readyImage') : row.state))}
      <small>${esc(row.provider === 'upload' ? t('upload') : row.provider)} · ${new Date(row.created).toLocaleString('zh-CN')}</small></div>
      ${row.error ? '<p class="art-warning">' + esc(t(row.error)) + '</p>' : ''}
      ${row.remote ? '<small>ComfyUI · ' + esc(row.remote) + '</small>' : ''}`
  }
  function stale(row) {
    return row.target.startsWith('shots/') && row.refs.some((ref) => pinned(ref.target)?.uid !== ref.picture)
  }
  function thumb(key) {
    const version = pinned(key) ?? ready(key)[0]
    const latest = versions(key)[0]
    return `<button type="button" class="art-tile" data-action="gallery:${key}" aria-label="${t('versions')}">
      ${version ? image(version.uid, label(key)) : icon(key.split('/')[0])}
      <span>${version ? t(version.pinned ? (kind(key) === 'renderShot' ? 'picked' : 'baseImage') : 'candidate') : t('noImage')}</span></button>
      ${latest && latest.state !== 'ready' ? '<small class="art-warning">' + t(latest.state) + '</small>' : ''}
      ${version && stale(version) ? '<small class="art-warning">' + t('refChange') + '</small>' : ''}`
  }
  function controls(id) {
    const key = targetKey(id)
    return `<section class="media">${thumb(key)}
      <div class="actions">${btn('paint:' + key, kind(key), 'accent', 'ai', versions(key).some(pending))}${btn('gallery:' + key, 'versions')}</div></section>`
  }
  function album(key) {
    const history = versions(key)
    const body =
      `<div class="line"><h3>${esc(label(key))}</h3>${btn('upload:' + key, 'uploadImage')}</div>` +
      (history.length
        ? history
            .map(
              (row) => `<article class="version">
        ${row.state === 'ready' ? `<a href="${url(row.uid)}" target="_blank" rel="noopener" aria-label="${t('viewImage')}">${image(row.uid, label(key))}</a>` : ''}
        <div>${status(row)}${row.width ? `<small>${row.width} × ${row.height}</small>` : ''}
        ${row.refs.length ? `<div class="refstrip">${row.refs.map((ref) => `<span>${rows.some((x) => x.uid === ref.picture) ? image(ref.picture, ref.name) : ''}${esc(ref.name)}</span>`).join('')}</div>` : ''}
        ${stale(row) ? '<small class="art-warning">' + t('staleReference') + '</small>' : ''}
        ${row.prompt ? `<details><summary>${t('generationText')}</summary><pre>${esc(row.prompt)}</pre></details>` : ''}
        <div class="actions">
        ${
          row.state === 'ready'
            ? btn(
                'pin:' + row.uid,
                row.pinned ? 'unpick' : kind(key) === 'renderShot' ? 'pickShot' : 'pick',
                row.pinned ? '' : 'accent',
              ) + `<a href="${url(row.uid)}" download="${row.uid}.png">${t('download')}</a>`
            : ''
        }
        ${
          pending(row)
            ? btn('stop:' + row.uid, row.state === 'queued' ? 'stopQueue' : 'stopImage')
            : row.pinned
              ? ''
              : btn('discard:' + row.uid, 'delete', 'danger')
        }</div>
        </div></article>`,
            )
            .join('')
        : empty('emptyGallery'))
    dialog('versions', body, kind(key), () => paint(key))
    modal.querySelector('[type=submit]').disabled = history.some(pending)
  }
  function upload(key) {
    dialog(
      'uploadImage',
      `<label>${esc(label(key))}<input type="file" name="file" accept="image/png,image/jpeg,image/webp" required></label><small>${t('uploadHint')}</small>`,
      'uploadImage',
      async ({ file }) => {
        if (!file.size || file.size > 5242880) throw new Error('imageSize')
        const bytes = await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result.split(',')[1])
          reader.onerror = () => reject(new Error('imageInvalid'))
          reader.readAsDataURL(file)
        })
        await change({ op: 'upload', target: key, bytes }, 'imageSaved')
        album(key)
      },
    )
  }
  function providerName() {
    const data = config ?? defaults()
    const engine = data[data.kind]
    if (data.kind === 'minimax') return engine.model
    return engine.model
      ? (data.kind === 'seedream' ? t('ark') + ' · ' : '') + engine.model + ' · ' + engine.base
      : 'ComfyUI · ' + engine.base
  }
  function paint(key) {
    const { p, ep } = current()
    const saved = config ?? defaults()
    const local = ['comfy', 'basic'].includes(saved.kind)
    const engine = saved[saved.kind]
    const batch = key === 'batch'
    const keys = batch ? ep.shots.map((s) => 'shots/' + ep.id + '/' + s.id) : [key]
    const preferred = keys.some((k) => slots(p, k, rows).some((x) => x.picture)) ? 'available' : 'text'
    const body = `<small>${esc(providerName())}</small>
      ${saved.kind === 'comfy' && !engine.graph ? '<p class="art-warning">' + t('noWorkflow') + '</p>' : ''}
      ${saved.kind === 'basic' ? '<small>' + t(engine.checkpoint ? 'basicHelp' : 'imageCheckpoint') + '</small>' : ''}
      ${!local && !engine.key && !(saved.kind === 'minimax' ? settings.miniKeyed : saved.kind === 'seedream' ? settings.arkKeyed : settings.keyed) ? '<p class="art-warning">' + t(saved.kind === 'minimax' ? 'miniKey' : 'noKey') + '</p>' : ''}
      ${select(
        'mode',
        'mode',
        [
          ['available', t('available')],
          ['require', t('require')],
          ['text', t('textOnly')],
        ],
        preferred,
      )}
      ${
        batch
          ? `<div class="actions"><button type="button" data-all>${t('selectAllShots')}</button>
      <button type="button" data-missing>${t('selectMissing')}</button><small data-count></small></div>`
          : ''
      }
      <div class="batch">${keys
        .map((k) => {
          const disabled = versions(k).some(pending)
          return `<div class="batch-item"><label><input type="checkbox" name="targets" value="${k}" ${disabled ? 'disabled' : !batch || !ready(k).length ? 'checked' : ''}>${esc(label(k))} ${disabled ? t('imageBusy') : ''}</label>
          <div data-preview></div></div>`
        })
        .join('')}</div>
      ${field('extra', 'extra', '', 2, 'extraHint', 2000)}<small>${t('bill')}</small>`
    const refs = (k, mode) => (mode === 'text' ? [] : slots(p, k, rows))
    dialog(
      batch ? 'batch' : kind(key),
      body,
      'startPaint',
      async (f, fields) => {
        const targets = fields.getAll('targets')
        if (!targets.length || targets.length > 100) throw new Error('noSelected')
        if (saved.kind === 'comfy' && !engine.graph) throw new Error('noWorkflow')
        if (saved.kind === 'basic' && !engine.checkpoint) throw new Error('imageCheckpoint')
        const provider = { ...engine, kind: saved.kind }
        delete provider.filename
        const items = targets.map((target) => ({
          target,
          refs: refs(target, f.mode)
            .map((x) => x.picture)
            .filter(Boolean),
        }))
        await change({ op: 'paint', items, mode: f.mode, extra: f.extra, provider }, 'queuedInfo')
      },
      btn('setup', 'drawing'),
    )
    const form = modal.querySelector('form')
    const checks = [...form.querySelectorAll('[name=targets]')]
    const count = () => {
      if (batch)
        $('[data-count]').textContent =
          t('currentBatch') + ' ' + checks.filter((x) => x.checked).length + ' / ' + keys.length
    }
    const refresh = () => {
      count()
      for (const box of checks) {
        const links = refs(box.value, form.elements.mode.value)
        const active = links.filter((x) => x.picture)
        const preview = box.parentElement.nextElementSibling
        preview.innerHTML = `<div class="refstrip">${links.map((x) => `<span>${x.picture ? image(x.picture, x.name) : ''}${esc(x.name)}${x.picture ? '' : ' · ' + t('noAnchor')}</span>`).join('') || t('noRef')}</div>
          <details><summary>${t('generationText')}</summary><pre>${esc(direction(p, box.value, active, form.elements.extra.value))}</pre></details>`
      }
    }
    if (batch) {
      $('[data-all]').onclick = () => {
        for (const x of checks) x.checked = !x.disabled
        count()
      }
      $('[data-missing]').onclick = () => {
        for (const x of checks) x.checked = !x.disabled && !ready(x.value).length
        count()
      }
    }
    form.elements.mode.onchange = refresh
    form.elements.extra.oninput = () => {
      for (const box of checks) {
        const active = refs(box.value, form.elements.mode.value).filter((x) => x.picture)
        box.closest('.batch-item').querySelector('pre').textContent = direction(
          p,
          box.value,
          active,
          form.elements.extra.value,
        )
      }
    }
    for (const box of checks) box.onchange = count
    refresh()
  }

  function studio() {
    if (loadingError || !settings) return headings('art')
    const { p, ep } = current()
    return (
      headings('art', btn('setup', 'drawing', 'primary') + btn('refresh', 'refreshArt')) +
      `<section class="paper art-banner"><div class="actions">${icon('art')}<h3>${esc(providerName())}</h3></div><p>${t('drawHelp')}</p>
        <div class="actions">${['characters', 'scenes'].map((type) => btn('nav:' + type, t(type) + ' · ' + p[type].filter((a) => pinned(type + '/' + a.id)).length + ' / ' + p[type].length, 'accent', type)).join('')}
          ${btn('nav:shots', 'shots', '', 'shots')}</div></section>` +
      headings('taskLog', ep?.shots.length ? btn('batch', 'batch', 'accent', 'ai') : '') +
      (rows.length
        ? `<section class="rows">${rows
            .slice(0, 100)
            .map(
              (row) => `<article class="row log">
        ${row.state === 'ready' ? image(row.uid, label(row.target)) : icon('art')}
        <div class="grow"><h3>${esc(label(row.target))}</h3>${status(row)}${stale(row) ? pill(t('refChange')) : ''}</div>
        <div class="actions">${
          pending(row)
            ? btn('stop:' + row.uid, row.state === 'queued' ? 'stopQueue' : 'stopImage')
            : row.state === 'failed' || row.state === 'cancelled'
              ? btn('paint:' + row.target, 'retryImage')
              : ''
        }
        ${btn('gallery:' + row.target, 'versions')}</div></article>`,
            )
            .join('')}</section>`
        : empty('artEmpty', btn('nav:characters', 'characters')))
    )
  }
  async function action(key, id) {
    if (key !== 'refresh' && (loadingError || !settings)) throw new Error('imageListError')
    if (key.startsWith('v')) return video.action(key, id)
    switch (key) {
      case 'fetchModels': {
        const { names } = await api({
          op: 'checkpoints',
          base: modal.querySelector('[name=basicBase]').value.trim(),
        })
        $('[data-checkpoint]').innerHTML = select('checkpoint', 'checkpoint', names, names[0])
        return
      }
      case 'setup':
        return setup()
      case 'gallery':
        return album(id)
      case 'upload':
        return upload(id)
      case 'paint':
        return paint(id)
      case 'batch':
        return paint('batch')
      case 'refresh':
        await load(current().record.id)
        render(true)
        return
      case 'stop': {
        const result = await api({ op: 'stopImage', id: albumId, uid: id })
        reset(albumId)
        update(result)
        modal.close()
        render(true)
        return
      }
      case 'discard':
      case 'pin': {
        const item = rows.find((x) => x.uid === id)
        if (key === 'discard' && !confirm(t('removePicture'))) return
        await change(
          key === 'pin'
            ? { op: 'choose', uid: id, previous: pinned(item.target)?.uid ?? null }
            : { op: 'discardImage', uid: id },
          'saved',
        )
        return
      }
    }
  }
  return {
    load,
    action,
    studio,
    controls,
    video,
    warning: () => (loadingError ? t('imageListError') : ''),
    count: () => rows.filter(pending).length,
  }
}
