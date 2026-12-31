/** Video settings, first-frame review and per-shot take management. */
import { mediaDefaults } from './model.mjs'
import { fitsFrame, motionPrompt } from './motion.mjs'

/** @param {object} ui Shared studio controls.
 * @param {object} media Current gallery and actions.
 * @returns Video workspace, shot actions and tab-local settings.
 */
export function createVideo(ui, media) {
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
    notify,
    current,
    render,
    read,
    picker,
  } = ui
  const { pending, pinned, label, image, params, change } = media
  let config,
    filter = 'vAny'
  const takes = (k) => media.clips().filter((r) => r.target === k)
  const selected = (k) => takes(k).find((r) => r.pinned)
  const ready = (k) => takes(k).filter((r) => r.state === 'ready')
  const keyFor = (id) => 'shots/' + current().ep.id + '/' + id
  const url = (row) => '/studio-video?id=' + row.uid
  const opts = () => {
    const settings = media.settings()
    return (
      config ?? {
        kind: mediaDefaults(current().p.route, settings.miniKeyed).video,
        minimax: { model: 'MiniMax-H3', resolution: '768P' },
        seedance: { base: settings.arkBase, model: settings.seedance, key: '', resolution: '720p' },
        motion: { base: settings.comfy, inputs: [''], positive: '', output: '' },
      }
    )
  }
  const secret = () => opts().seedance.key || media.key()
  const title = () =>
    opts().kind === 'minimax'
      ? opts().minimax.model + ' · ' + opts().minimax.resolution
      : opts().kind === 'seedance'
        ? 'Seedance · ' + opts().seedance.model + ' · ' + opts().seedance.resolution
        : 'ComfyUI · ' + opts().motion.base
  function setup() {
    const saved = opts()
    const { seedance, motion } = saved
    dialog(
      'clipSetup',
      select(
        'engine',
        'clipEngine',
        [
          ['seedance', t('seedance')],
          ['minimax', t('miniVideo')],
          ['motion', t('clipLocal')],
        ],
        saved.kind,
      ) +
        `<div data-engine="seedance">
       ${field('model', 'arkModel', seedance.model)}
       <label>${t('arkKey')}<input type="password" name="key" maxlength="4096" autocomplete="off"></label>
       <small>${t(media.key() || media.settings().arkKeyed ? 'useArk' : 'clipKey')}</small>
       ${select('resolution', 'clipRes', ['480p', '720p', '1080p'], seedance.resolution)}
       <small>${t('clipArkHelp')}</small>
     </div>
     <div data-engine="minimax">
       ${select('miniRes', 'clipRes', ['768P', '2K'], saved.minimax.resolution)}
       <small>${t(media.settings().miniKeyed ? 'miniReady' : 'miniKey')}</small>
       <small>${t('miniClipHelp')}</small>
     </div>
     <div data-engine="motion">
       ${field('base', 'comfyUrl', motion.base)}
       <label>${t('template')}<input type="file" name="workflow" accept=".json"></label>
       <small data-workflow>${esc(motion.filename)}</small>
       ${field('input', 'frameNode', motion.inputs[0])}
       ${pair(field('positive', 'node', motion.positive), field('output', 'clipNode', motion.output))}
       <small>${t('clipLocalHelp')}</small>
     </div><small>${t('volatile')}</small>`,
      'applySettings',
      async (f) => {
        const next = { ...saved, kind: f.engine }
        if (f.engine === 'minimax') {
          if (!media.settings().miniKeyed) throw new Error('miniKey')
          next.minimax = { ...saved.minimax, resolution: f.miniRes }
        } else if (f.engine === 'seedance') {
          if (!f.key.trim() && !media.key() && !media.settings().arkKeyed) throw new Error('clipKey')
          if (!f.model.trim()) throw new Error('clipConfig')
          next.seedance = { ...seedance, key: f.key.trim(), model: f.model.trim(), resolution: f.resolution }
        } else {
          const graph = f.workflow?.size ? await read(f.workflow) : motion.graph
          const positive = f.positive.trim(),
            output = f.output.trim(),
            input = f.input.trim()
          if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(f.base.trim()))
            throw new Error('clipConfig')
          if (
            !graph ||
            graph[input]?.class_type !== 'LoadImage' ||
            graph[positive]?.class_type !== 'CLIPTextEncode' ||
            !['SaveVideo', 'VHS_VideoCombine'].includes(graph[output]?.class_type)
          )
            throw new Error('clipMapping')
          next.motion = {
            base: f.base.trim(),
            graph,
            inputs: [input],
            positive,
            output,
            filename: f.workflow?.name || motion.filename,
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
    form.key.value = seedance.key
    form.engine.onchange = () => {
      for (const node of modal.querySelectorAll('[data-engine]')) {
        node.hidden = node.dataset.engine !== form.engine.value
        for (const el of node.querySelectorAll('input,select')) el.disabled = node.hidden
      }
    }
    form.engine.onchange()
    form.workflow.onchange = async () => {
      const file = form.workflow.files[0]
      if (!file) return
      try {
        const graph = await read(file)
        if (form.workflow.files[0] !== file) return
        const ids = (...names) => Object.keys(graph).filter((k) => names.includes(graph[k]?.class_type))
        const single = (list) => (list.length === 1 ? list[0] : '')
        form.input.value = single(ids('LoadImage'))
        form.output.value = single(ids('SaveVideo', 'VHS_VideoCombine'))
        const prompts = ids('CLIPTextEncode')
        form.positive.value =
          single(prompts) || single(prompts.filter((id) => /positive|正向/i.test(graph[id]._meta?.title)))
        modal.querySelector('[data-workflow]').textContent = t('verifyNodes')
      } catch {
        if (modal.open && form.workflow?.files[0] === file)
          modal.querySelector('[data-workflow]').textContent = t('invalidFile')
      }
    }
  }
  function make(key) {
    const { ep, p } = current()
    const saved = opts()
    const mini = saved.kind === 'minimax'
    const cloud = saved.kind !== 'motion'
    const engine = saved[saved.kind]
    const batch = !key
    const shots = ep.shots.map((s) => ({ s, target: keyFor(s.id) })).filter((o) => batch || o.target === key)
    const missing = mini
      ? !media.settings().miniKeyed
      : cloud
        ? !secret() && !media.settings().arkKeyed
        : !engine.graph
    const body = `<h3>${esc(title())}</h3>
     ${missing ? '<p class="art-warning">' + t(mini ? 'miniKey' : cloud ? 'clipKey' : 'clipMapping') + '</p>' : ''}
     <small>${t(mini ? 'miniClipHelp' : cloud ? 'clipArkHelp' : 'clipLocalHelp')}</small>
     ${batch ? '<div class="actions">' + btn('vAll', 'selectAllShots') + btn('vMissing', 'missingVideos') + '</div>' : ''}
     <div class="batch">${shots
       .map(({ s, target }) => {
         const frame = pinned(target)
         const problem = takes(target).some(pending)
           ? 'clipBusy'
           : !frame
             ? 'clipFrame'
             : cloud && !fitsFrame(frame, mini)
               ? mini
                 ? 'miniDimensions'
                 : 'clipDimensions'
               : ''
         const secs = Math.max(4, Math.min(15, s.seconds))
         return `<div class="batch-item clip-choice">
        <label><input type="checkbox" value="${target}" name="targets" ${problem ? 'disabled' : !batch || !ready(target).length ? 'checked' : ''}>
        ${frame ? image(frame.uid, label(target)) : icon('shots')}${esc(label(target))} · ${s.seconds}${t('sec')}</label>
        ${
          problem
            ? '<small class="art-warning">' + t(problem) + '</small>'
            : cloud
              ? select(
                  'seconds' + s.id,
                  'clipDuration',
                  Array.from({ length: 12 }, (_, i) => [String(i + 4), i + 4 + t('sec')]),
                  String(secs),
                )
              : ''
        }
        <details><summary>${t('generationText')}</summary><pre></pre></details>
       </div>`
       })
       .join('')}</div>
     ${field('extra', 'motionExtra', '', 2, 'motionHint', 2000)}
     <strong data-total></strong><small>${t(cloud ? 'clipBill' : 'clipSend')}</small>`
    dialog(
      batch ? 'filmBatch' : 'film',
      body,
      'filmStart',
      async (f) => {
        const provider = { ...engine, kind: saved.kind }
        delete provider.filename
        if (saved.kind === 'seedance') provider.key = secret()
        const items = shots.flatMap(({ s, target }, i) =>
          checks[i].checked
            ? [{ target, source: pinned(target).uid, seconds: cloud ? Number(f['seconds' + s.id]) : null }]
            : [],
        )
        if (!items.length || items.length > 100) throw new Error('noSelected')
        await change({ op: 'film', items, provider, extra: f.extra }, 'clipQueued')
      },
      btn('vSetup', 'clipSetup'),
    )
    const form = modal.querySelector('form')
    const checks = [...form.querySelectorAll('[name=targets]')]
    const update = () => {
      const count = checks.filter((x) => x.checked).length
      const total = cloud
        ? shots.reduce(
            (n, { s }, i) => n + (checks[i].checked ? Number(form.elements['seconds' + s.id].value) : 0),
            0,
          )
        : 0
      $('[data-total]').textContent =
        t('currentBatch') +
        ' ' +
        count +
        ' / ' +
        shots.length +
        (cloud ? ' · ' + t('total') + ' ' + total + t('sec') : '')
      const submit = form.querySelector('[type=submit]')
      submit.textContent = t('filmStart') + (count ? ' · ' + count : '')
      submit.disabled = missing || !count || count > 100
    }
    form.onchange = update
    const preview = () =>
      shots.forEach(({ s }, i) => {
        checks[i].closest('.clip-choice').querySelector('pre').textContent = motionPrompt(
          p,
          s,
          form.elements.extra.value,
        )
      })
    form.elements.extra.oninput = preview
    if (batch) {
      $('[data-action=vAll]').onclick = () => {
        for (const box of checks) box.checked = !box.disabled
        update()
      }
      $('[data-action=vMissing]').onclick = () => {
        for (const box of checks) box.checked = !box.disabled && !ready(box.value).length
        update()
      }
    }
    preview()
    update()
  }

  function upload(target) {
    dialog(
      'clipImport',
      '<label>' +
        esc(label(target)) +
        '<input type="file" name="file" accept="video/mp4,video/webm" required></label><small>' +
        t('clipFiles') +
        '</small>',
      'clipImport',
      async ({ file }) => {
        if (!file.size || file.size > 128 * 1024 * 1024) throw new Error('clipSize')
        const res = await fetch('/studio-video?' + new URLSearchParams({ ...params(), target }), {
          method: 'POST',
          headers: { 'x-studio': '1', 'content-type': 'application/octet-stream' },
          body: file,
        })
        if (!res.ok) throw new Error((await res.json()).error || 'clipInvalid')
        media.apply(await res.json())
        history(target)
      },
    )
  }
  function details(row) {
    const info = [
      row.provider === 'upload' ? t('upload') : row.provider,
      row.resolution,
      row.aspect,
      row.seconds ? row.seconds + t('sec') : '',
      row.bytes
        ? row.bytes < 1048576
          ? Math.ceil(row.bytes / 1024) + ' KiB'
          : (row.bytes / 1048576).toFixed(2) + ' MiB'
        : '',
    ].filter(Boolean)
    return `<div class="actions">${pill(t(row.pinned ? 'picked' : row.state === 'ready' ? 'clipReady' : row.state))}
     ${row.source && pinned(row.target)?.uid !== row.source ? pill(t('frameChanged')) : ''}</div>
     <small>${esc(info.join(' · '))}</small>
     ${row.error ? '<p class="art-warning">' + t(row.error) + '</p>' : ''}`
  }
  function stop(row) {
    return btn('vStop:' + row.uid, row.state === 'queued' ? 'stopQueue' : 'stopImage')
  }
  function history(target) {
    const rows = takes(target).sort((a, b) => b.pinned - a.pinned)
    const body =
      `<div class="line"><h3>${esc(label(target))}</h3>${btn('vImport:' + target, 'clipImport', '', '', rows.some(pending))}</div>` +
      (rows
        .map(
          (row) => `<article class="take">
     ${row.state === 'ready' ? '<video controls playsinline preload="metadata" src="' + url(row) + '"></video>' : ''}
     ${details(row)}
     <small>${new Date(row.created).toLocaleString('zh-CN')}${row.remote ? ' · ' + esc(row.remote) : ''}</small>
     ${row.prompt ? '<details><summary>' + t('generationText') + '</summary><pre>' + esc(row.prompt) + '</pre></details>' : ''}
     <div class="actions">
     ${
       row.state === 'ready'
         ? btn('vPick:' + row.uid, row.pinned ? 'unpick' : 'clipPick', 'accent') +
           '<a href="' +
           url(row) +
           '" download="' +
           esc(label(target).replace(/[\\/:*?"<>|]/g, '-')) +
           '-' +
           row.uid.slice(0, 8) +
           '.' +
           row.mime.split('/')[1] +
           '">' +
           t('download') +
           '</a>'
         : ''
     }
     ${pending(row) ? stop(row) : row.remote && row.state !== 'ready' ? btn('vResume:' + row.uid, 'clipResume', 'accent') : ''}
     ${row.pinned || pending(row) ? '' : btn('vDelete:' + row.uid, 'delete', 'danger')}
     </div></article>`,
        )
        .join('') || empty('noTakes'))
    dialog('takes', body, 'film', () => make(target), btn('vSetup', 'clipSetup'))
    modal.querySelector('[type=submit]').disabled = rows.some(pending) || !pinned(target)
  }
  function controls(target) {
    const list = takes(target)
    const active = list.find(pending)
    return (
      '<div class="actions film-actions">' +
      (active
        ? stop(active)
        : pinned(target)
          ? btn('vMake:' + target, 'film', 'accent', 'video')
          : btn('gallery:' + target, 'setFrame')) +
      btn('vTakes:' + target, t('takes') + (list.length ? ' · ' + list.length : '')) +
      '</div>'
    )
  }
  function studio() {
    const { ep } = current()
    if (!media.settings()) return headings('video')
    const keys = ep?.shots.map((s) => keyFor(s.id)) ?? []
    const num = keys.filter((k) => ready(k).length).length
    const filters = {
      vAny: () => true,
      vNeed: (k) => !ready(k).length,
      vRunning: (k) => takes(k).some(pending),
      vSelected: (k) => selected(k),
      vFailed: (k) => ['failed', 'cancelled'].includes(takes(k)[0]?.state),
    }
    const tabs =
      '<div class="actions clip-tabs">' +
      Object.entries(filters)
        .map(([key, match]) =>
          btn('vFilter:' + key, t(key) + ' · ' + keys.filter(match).length, filter === key ? 'accent' : ''),
        )
        .join('') +
      '</div>'
    const visible = keys.map((k, i) => ({ k, i })).filter(({ k }) => filters[filter](k))
    return (
      headings(
        'video',
        btn('vSetup', 'clipSetup') +
          btn('refresh', 'refreshArt') +
          (keys.length ? btn('vBatch', 'filmBatch', 'primary', 'video') : ''),
      ) +
      (ep ? picker() : '') +
      `<section class="paper clip-banner"><div class="line"><h3>${esc(title())}</h3>${pill(t('doneClips') + ' ' + num + ' / ' + keys.length)}</div>
       <p>${t('clipHelp')}</p><div class="actions">${btn('nav:shots', 'shots', 'accent', 'shots')}${pill(t('clipFrames') + ' ' + keys.filter(pinned).length)}${pill(t('clipChosen') + ' ' + keys.filter(selected).length)}</div></section>` +
      (keys.length
        ? tabs +
          (visible.length
            ? '<section class="cards">' +
              visible
                .map(({ k, i }) => {
                  const list = takes(k)
                  const chosen = selected(k) ?? ready(k)[0]
                  const latest = list[0]
                  const frame = pinned(k)
                  const poster = chosen ? (media.has(chosen.source) ? chosen.source : null) : frame?.uid
                  return `<article class="card clip-card">
         <div class="line"><h3>${t('shot')} ${String(i + 1).padStart(2, '0')}</h3><small>${ep.shots[i].seconds}${t('sec')}</small></div>
         <button type="button" data-action="${chosen ? 'vTakes:' : 'gallery:'}${k}" class="clip-screen">
         ${poster ? image(poster, label(k)) : chosen ? '<video muted playsinline preload="metadata" src="' + url(chosen) + '"></video>' : icon('video')}<span>${chosen ? t('playClip') : frame ? t('clipFirst') : t('setFrame')}</span></button>
         <div class="clip-description">${esc(ep.shots[i].description || ep.shots[i].dialogue)}</div>
         ${latest ? details(latest) : '<small>' + t(frame ? 'clipAwait' : 'clipFrame') + '</small>'}
         ${chosen && chosen !== latest ? '<small>' + t(chosen.pinned ? 'hasSelected' : 'hasPrevious') + '</small>' : ''}
         ${controls(k)}
       </article>`
                })
                .join('') +
              '</section>'
            : empty('vEmpty', btn('vFilter:vAny', 'vAny')))
        : empty(ep ? 'emptyShot' : 'emptyEpisode'))
    )
  }
  async function action(key, id) {
    const item = media.clips().find((row) => row.uid === id)
    switch (key) {
      case 'vFilter':
        filter = id
        return render(true)
      case 'vSetup':
        return setup()
      case 'vBatch':
        return make()
      case 'vMake':
        return make(id)
      case 'vTakes':
        return history(id)
      case 'vImport':
        return upload(id)
      case 'vPick':
        return change({ op: 'pickClip', uid: id, previous: selected(item.target)?.uid ?? null }, 'saved')
      case 'vStop':
        if (item.state === 'running' && !confirm(t('stopActive'))) return
        return change({ op: 'stopClip', uid: id })
      case 'vDelete':
        if (confirm(t('deleteTake'))) await change({ op: 'deleteClip', uid: id }, 'saved')
        return
      case 'vResume':
        if (item.kind === 'seedance' && !secret() && !media.settings().arkKeyed) throw new Error('clipKey')
        return change({ op: 'resumeClip', uid: id, key: item.kind === 'seedance' ? secret() : '' }, 'clipResumed')
    }
  }
  return {
    action,
    studio,
    controls,
    reset: () => {
      config = undefined
      filter = 'vAny'
    },
  }
}
