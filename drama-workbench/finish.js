/** Episode timeline, voice profiles, mix tracks and downloadable masters. */
import { timeline, subtitles, cast, stamp, moods, speechModels, directionFor } from './timeline.mjs'

/** @param {object} ui Studio dialog, project and navigation controls.
 * @returns Post-production page controller.
 */
export function createFinish(ui) {
  const {
    modal,
    btn,
    esc,
    t,
    field,
    pair,
    select,
    dialog,
    picker,
    headings,
    notify,
    pill,
    empty,
    current,
    api,
    render,
  } = ui
  let state,
    project,
    secret = '',
    tab = 'sequence',
    timer,
    sequence = 0,
    preview,
    pollError = false
  const moodOptions = moods.map((x) => [x, t('mood_' + x)])
  const presets = [
    'female-chengshu',
    'female-yujie',
    'male-qn-jingying',
    'male-qn-qingse',
    'female-tianmei',
    'male-qn-daxuesheng',
  ]
  const url = (uid) => '/studio-master?id=' + uid
  const number = (name, key, value, min, max, step = 1) =>
    `<label>${t(key)}<input name="${name}" type="number" min="${min}" max="${max}" step="${step}" value="${value}" required></label>`
  const toggle = (name, key, checked) =>
    `<label class="post-check"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}>${t(key)}</label>`
  const active = () => state?.masters.find((job) => job.state === 'running')
  const args = () => ({ id: project, version: current().record.version, revision: state.revision })
  const profiles = () => cast(current().p, state.voices, state.mix)
  const cut = (e) => state.cuts.find((s) => s.target === e.target)
  const asset = (uid) => state.sounds.find((x) => x.uid === uid)
  const keyInput = () =>
    `<label>${t('speechKey')}<input name="key" type="password" autocomplete="off" maxlength="4096"></label><small>${t(state.keyed ? 'speechEnv' : 'speechHelp')}</small>`
  const setKey = () => {
    modal.querySelector('[name=key]').value = secret
  }
  const clock = (ms) => stamp(ms).slice(ms >= 3600000 ? 0 : 3, -4)
  function release() {
    if (preview) URL.revokeObjectURL(preview)
    preview = undefined
  }
  modal.addEventListener('close', release)
  function reset(id) {
    sequence++
    clearTimeout(timer)
    if (project !== id) {
      state = undefined
      secret = ''
      tab = 'sequence'
      project = id
      release()
    }
  }
  function update(result) {
    sequence++
    clearTimeout(timer)
    state = result
    pollError = false
    if (active()) timer = setTimeout(poll, 1300)
  }
  async function poll() {
    if (current().page !== 'finish') return
    if (modal.open || current().busy) {
      timer = setTimeout(poll, 1200)
      return
    }
    const seq = sequence
    try {
      const result = await api({ op: 'postState', id: project })
      if (seq !== sequence || current().page !== 'finish') return
      if (current().busy || modal.open) {
        timer = setTimeout(poll, 1200)
        return
      }
      const changed = JSON.stringify(state.masters) !== JSON.stringify(result.masters)
      update(result)
      if (changed && tab === 'masters') render(true)
      else if (changed) {
        const area = document.querySelector('.post-progress')
        if (area && active()) {
          area.querySelector('strong').textContent =
            t(active().stage) + ' · ' + active().done + ' / ' + active().total
          area.querySelector('progress').value = active().done
        } else render(true)
      }
    } catch {
      if (seq === sequence) {
        pollError = true
        render(true)
      }
    }
  }
  async function load(id) {
    reset(id)
    update(await api({ op: 'postState', id }))
  }
  async function change(data, message = 'saved') {
    const result = await api({ ...args(), ...data })
    update(result)
    modal.close()
    render(true)
    notify(t(message))
  }
  function save(edit) {
    const mix = structuredClone(state.mix)
    edit(mix)
    return change({ op: 'postSave', mix })
  }
  function configure() {
    const mix = state.mix
    dialog(
      'postOptions',
      pair(
        select('quality', 'postQuality', ['720p', '1080p'], mix.quality),
        number('original', 'sourceGain', mix.original, 0, 200),
      ) +
        toggle('dub', 'postDub', mix.dub) +
        (mix.tracks.length ? '<small>' + t('dubTracksHint') + '</small>' : '') +
        toggle('smart', 'smartEdit', mix.smart) +
        '<small>' +
        t('smartHint') +
        '</small>' +
        toggle('burn', 'postBurn', mix.burn) +
        toggle('speakers', 'postSpeakers', mix.speakers) +
        '<small>' +
        t('postOptionHelp') +
        '</small>' +
        keyInput(),
      'save',
      async (f) => {
        await save((m) =>
          Object.assign(m, {
            quality: f.quality,
            original: +f.original,
            dub: !!f.dub,
            smart: !!f.smart,
            burn: !!f.burn,
            speakers: !!f.speakers,
          }),
        )
        secret = f.key.trim()
      },
      '',
      true,
    )
    setKey()
  }
  function profile(form, role) {
    const voice = (
      form.engine === 'windows' ? form.local : form.engine === 'minimax' ? form.miniVoice : form.speaker
    )?.trim()
    if (!voice) throw new Error('voiceOffline')
    return {
      role,
      engine: form.engine,
      voice,
      ...(form.engine === 'minimax' ? { model: form.speechModel, emotion: form.emotion } : {}),
      gain: Number(form.gain),
      rate: Number(form.rate),
    }
  }
  function editVoice(index) {
    const v = profiles()[index]
    const example = timeline(current().p, current().p.episodes)
      .flatMap((e) => e.cues)
      .find((c) => c.role === v.role)
    dialog(
      'voiceSetup',
      '<h3>' +
        esc(v.name) +
        '</h3>' +
        select(
          'engine',
          'voiceEngine',
          [
            ['minimax', t('voiceMini')],
            ['windows', t('voiceLocal')],
            ['doubao', t('voiceCloud')],
          ],
          v.engine,
        ) +
        '<div data-speech="windows">' +
        select('local', 'voiceName', state.voices.length ? state.voices : [['', t('noLocal')]], v.voice) +
        '</div>' +
        '<div data-speech="minimax">' +
        pair(
          select('speechModel', 'speechModel', speechModels, v.model ?? speechModels[0]),
          select('emotion', 'emotion', moodOptions, v.emotion ?? 'auto'),
        ) +
        '<label>' +
        t('miniVoice') +
        '<input list="miniVoices" name="miniVoice" maxlength="160" value="' +
        esc(v.engine === 'minimax' ? v.voice : presets[index % presets.length]) +
        '"></label><datalist id="miniVoices">' +
        presets.map((id, i) => '<option value="' + id + '">' + t('preset' + i) + '</option>').join('') +
        '</datalist><small>' +
        t(state.miniKeyed ? 'miniSpeechHint' : 'miniKey') +
        '</small></div>' +
        '<div data-speech="doubao">' +
        field('speaker', 'speakerCode', v.engine === 'doubao' ? v.voice : 'zh_female_vv_uranus_bigtts') +
        keyInput() +
        '</div>' +
        pair(number('rate', 'talkSpeed', v.rate, 60, 180), number('gain', 'talkGain', v.gain, 0, 200)) +
        field('example', 'sampleText', example?.text || t('demoVoice'), 2, '', 80) +
        '<div class="audition"></div>',
      'save',
      async (f) => {
        const next = profile(f, v.role)
        await save((m) => {
          m.voices = m.voices.filter((x) => x.role !== v.role)
          m.voices.push(next)
        })
        if (next.engine === 'doubao') secret = f.key.trim()
      },
      btn('mixTry:' + index, 'listen', 'accent'),
      true,
    )
    setKey()
    const engine = modal.querySelector('[name=engine]')
    engine.onchange = () => {
      for (const area of modal.querySelectorAll('[data-speech]')) area.hidden = area.dataset.speech !== engine.value
    }
    engine.onchange()
  }
  async function listen(index) {
    const f = Object.fromEntries(new FormData(modal.querySelector('form')))
    const actor = profile(f, profiles()[index].role)
    if (actor.engine === 'minimax' && !state.miniKeyed) throw new Error('miniKey')
    const text = f.example.trim()
    if (!text) throw new Error('postSilent')
    const { audio } = await api({
      ...args(),
      op: 'postTry',
      profile: actor,
      text,
      key: actor.engine === 'doubao' ? f.key : '',
    })
    release()
    preview = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(audio), (v) => v.charCodeAt(0))], { type: 'audio/mpeg' }),
    )
    const player = new Audio(preview)
    player.controls = true
    modal.querySelector('.audition').replaceChildren(player)
    await player.play()
  }
  function importSound() {
    dialog(
      'importSound',
      select(
        'kind',
        'soundKind',
        [
          ['music', t('music')],
          ['effect', t('effect')],
        ],
        'music',
      ) +
        '<label>' +
        t('soundFile') +
        '<input name="file" type="file" accept=".mp3,.wav,.flac" required></label><small>' +
        t('soundHelp') +
        '</small>',
      'importSound',
      async (f) => {
        if (!f.file.size || f.file.size > 50 * 1024 * 1024) throw new Error('soundSize')
        const params = new URLSearchParams({ ...args(), kind: f.kind, name: f.file.name })
        const response = await fetch('/studio-sound?' + params, {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream', 'x-studio': '1' },
          body: f.file,
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'soundInvalid')
        update(result)
        modal.close()
        render(true)
        notify(t('saved'))
      },
    )
  }
  function track(uid, index) {
    const { ep } = current()
    if (!ep?.shots.length) throw new Error('postEmpty')
    const before = state.mix.tracks[index]
    const item = asset(before?.uid ?? uid)
    const fx = item.kind === 'effect'
    dialog(
      'arrange',
      '<h3>' +
        esc(item.name) +
        '</h3><small>' +
        esc(ep.title) +
        ' · ' +
        t(fx ? 'effectHelp' : 'musicHelp') +
        '</small>' +
        (fx
          ? select(
              'shot',
              'shot',
              ep.shots.map((s, i) => [s.id, String(i + 1) + ' · ' + (s.description || s.dialogue).slice(0, 30)]),
              before?.shot,
            )
          : '') +
        pair(
          number('offset', 'offset', (before?.offset ?? 0) / 1000, 0, 86400, 0.001),
          number('gain', 'talkGain', before?.gain ?? (fx ? 70 : 18), 0, 200),
        ),
      'save',
      (f) =>
        save((m) => {
          const row = {
            uid: item.uid,
            episode: ep.id,
            shot: f.shot ?? '',
            offset: Math.round(+f.offset * 1000),
            gain: +f.gain,
          }
          if (before) m.tracks[index] = row
          else {
            if (!fx) m.tracks = m.tracks.filter((s) => s.episode !== ep.id || s.shot)
            m.tracks.push(row)
          }
        }),
      '',
      true,
    )
  }
  function audioPage() {
    const { ep } = current()
    const rows = state.mix.tracks
      .map((item, index) => {
        if (item.episode !== ep?.id) return ''
        const n = ep.shots.findIndex((s) => s.id === item.shot)
        return `<article class="row"><div class="grow"><h3>${esc(asset(item.uid)?.name)}</h3>
      <small>${item.shot ? t('shot') + ' ' + (n + 1) : t('music')} · +${item.offset / 1000}${t('sec')} · ${item.gain}%</small></div>
      <div class="actions">${btn('mixEdit:' + index, 'modify')}${btn('mixDrop:' + index, 'untrack', 'danger')}</div></article>`
      })
      .join('')
    return (
      headings('tracks', btn('mixUpload', 'importSound', 'accent', 'add')) +
      (rows ? '<section class="rows">' + rows + '</section>' : empty('noTracks')) +
      headings('bank') +
      (state.sounds.length
        ? '<section class="cards">' +
          state.sounds
            .map(
              (a) => `<article class="card sound-card">
       ${pill(t(a.kind))}<h3>${esc(a.name)}</h3><audio preload="none" controls src="/studio-sound?id=${project}&uid=${a.uid}"></audio>
       <div class="actions">${btn('mixUse:' + a.uid, 'arrange', 'accent')}${btn('mixRemove:' + a.uid, 'delete', 'danger')}</div></article>`,
            )
            .join('') +
          '</section>'
        : empty('soundHelp'))
    )
  }
  function actors() {
    return (
      '<p>' +
      t('speakHelp') +
      '</p><section class="cards">' +
      profiles()
        .map(
          (v, i) => `<article class="card sound-card">
     <div class="line"><h3>${esc(v.name)}</h3>${pill(t(v.engine === 'windows' ? 'voiceLocal' : v.engine === 'minimax' ? 'voiceMini' : 'voiceCloud'))}</div>
     <strong>${esc(v.voice || t('noLocal'))}</strong>${v.engine === 'minimax' ? '<small>' + esc(v.model) + ' · ' + t('mood_' + v.emotion) + '</small>' : ''}<small>${t('talkSpeed')} ${v.rate} · ${t('talkGain')} ${v.gain}</small>
     ${btn('mixActor:' + i, 'voiceSetup', 'accent')}</article>`,
        )
        .join('') +
      '</section>'
    )
  }

  function download() {
    const { ep, p } = current()
    const text = subtitles(timeline(p, [ep]), state.mix.speakers)
    if (!text) throw new Error('postSilent')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    link.download = ep.title + '.srt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 2000)
  }
  function diagram(entries, sum) {
    const tracks = state.mix.tracks.filter((t) => t.episode === entries[0].ep)
    const lane = (name, items) =>
      `<div class="lane"><small>${t(name)}</small><svg viewBox="0 0 1000 22" preserveAspectRatio="none" aria-label="${t(name)}">${items.map(({ from, to, label, color }) => `<rect x="${(1000 * from) / sum}" width="${Math.max(0.4, (1000 * (to - from)) / sum)}" y="1" height="20" rx="3" class="${color}"><title>${esc(label)}</title></rect>`).join('')}</svg></div>`
    const cues = entries
      .flatMap((e) => e.cues)
      .map((c) => ({ ...c, label: c.name + ' · ' + c.text, color: 'spoken-segment' }))
    const audio = tracks.flatMap((a) => {
      const from = a.offset + (a.shot ? entries.find((e) => e.shot.id === a.shot)?.start : 0)
      if (!Number.isFinite(from) || from >= sum) return []
      return [
        {
          from,
          to: a.shot ? Math.min(sum, from + sum / 120) : sum,
          label: asset(a.uid)?.name,
          color: a.shot ? 'effect-segment' : 'music-segment',
        },
      ]
    })
    const video = entries.map((e) => ({
      from: e.start,
      to: e.end,
      label: t('shot') + ' ' + (e.index + 1) + ' · ' + e.shot.seconds + t('sec'),
      color: cut(e) ? 'cut-segment' : 'missing-segment',
    }))
    return (
      '<section class="paper lanes">' +
      lane('shots', video) +
      lane('dialogue', cues) +
      lane(
        'music',
        audio.filter((a) => a.color === 'music-segment'),
      ) +
      lane(
        'effect',
        audio.filter((a) => a.color === 'effect-segment'),
      ) +
      '</section>'
    )
  }
  function direct(index) {
    const { p, ep } = current()
    const e = timeline(p, [ep])[index]
    const saved = directionFor(state.mix, e)
    const src = cut(e)?.uid
    const roles = [...new Map(e.cues.map((c) => [c.role, c.name]))]
    let points = src && saved?.source === src && saved?.mouth ? [...saved.mouth] : []
    const same = src && src === saved?.source
    dialog(
      'directShot',
      '<h3>' +
        t('shot') +
        ' ' +
        (index + 1) +
        '</h3><small>' +
        esc(e.shot.dialogue) +
        '</small>' +
        pair(
          select('role', 'onScreen', roles, saved?.role),
          select('emotion', 'shotMood', [['inherit', t('inherit')], ...moodOptions], saved?.emotion),
        ) +
        '<small data-actor></small>' +
        select(
          'sync',
          'lipSync',
          [
            ['off', t('noSync')],
            ['auto', t('autoSync')],
            ['manual', t('manualSync')],
          ],
          same ? saved.sync : 'off',
        ) +
        '<small>' +
        t('syncHint') +
        '</small>' +
        (saved && saved.sync !== 'off' && !same ? '<p class="art-warning">' + t('syncSource') + '</p>' : '') +
        '<small data-sync-warning></small>' +
        (src
          ? '<div data-manual><small>' +
            t('markHint') +
            '</small><div class="mouth-frame"><video muted playsinline preload="auto" src="/studio-video?id=' +
            src +
            '"></video></div><small data-marker></small></div>'
          : ''),
      'save',
      async (f) => {
        f.emotion ||= 'inherit'
        if (f.sync !== 'off') {
          if (!state.lip) throw new Error('syncMissing')
          if (!src || f.role === 'narrator') throw new Error('syncSource')
          if (f.sync === 'manual' && (points.length !== 2 || points[1][0] - points[0][0] < 0.008))
            throw new Error('syncPoints')
        }
        await save((m) => {
          m.directions = m.directions.filter((d) => d.episode !== e.ep || d.shot !== e.shot.id)
          if (f.sync !== 'off' || f.emotion !== 'inherit')
            m.directions.push({
              episode: e.ep,
              shot: e.shot.id,
              role: f.role,
              emotion: f.emotion,
              sync: f.sync,
              ...(f.sync !== 'off' ? { source: src } : {}),
              ...(f.sync === 'manual' ? { mouth: points } : {}),
            })
        })
      },
      '',
      true,
    )
    const form = modal.querySelector('form')
    const manual = form.querySelector('[data-manual]')
    const frame = form.querySelector('.mouth-frame')
    function refresh() {
      const v = profiles().find((v) => v.role === form.elements.namedItem('role').value)
      form.querySelector('[data-actor]').textContent =
        (v?.voice || t('noLocal')) + ' · ' + t(v?.engine === 'minimax' ? 'emotionHint' : 'emotionMiniOnly')
      form.emotion.disabled = v?.engine !== 'minimax'
      form.querySelector('[data-sync-warning]').textContent =
        form.sync.value === 'off'
          ? ''
          : t(
              !state.lip
                ? 'syncMissing'
                : !src || form.elements.namedItem('role').value === 'narrator'
                  ? 'syncSource'
                  : !state.mix.dub
                    ? 'syncDub'
                    : 'syncLocal',
            )
      if (manual) manual.hidden = form.sync.value !== 'manual'
    }
    form.querySelector('[name=role]').onchange = refresh
    form.sync.onchange = refresh
    refresh()
    if (!frame) return
    function draw() {
      for (const dot of frame.querySelectorAll('i')) dot.remove()
      for (const [x, y] of points) {
        const dot = document.createElement('i')
        dot.style.left = x * 100 + '%'
        dot.style.top = y * 100 + '%'
        frame.append(dot)
      }
      form.querySelector('[data-marker]').textContent = t('points') + ' ' + points.length + ' / 2'
    }
    frame.onclick = (event) => {
      const r = frame.getBoundingClientRect()
      if (points.length === 2) points = []
      points.push([(event.clientX - r.left) / r.width, (event.clientY - r.top) / r.height])
      points.sort((a, b) => a[0] - b[0])
      form.dispatchEvent(new Event('input'))
      draw()
    }
    draw()
  }
  function sequencePage(entries) {
    if (!entries.length) return empty('postEmpty', btn('nav:shots', 'shots'))
    const sum = entries.at(-1).end
    const content = entries
      .map((e) => {
        const sounds = state.mix.tracks.filter((a) => a.episode === e.ep && a.shot === e.shot.id)
        return `<article class="row"><div class="cut-time"><strong>${clock(e.start)} – ${clock(e.end)}</strong>
       <small>${t('shot')} ${e.index + 1} · ${cut(e) ? t('picked') : t('postAbsent')}</small></div>
       <div class="grow"><h3>${esc(e.shot.description || e.shot.frame)}</h3>
       ${e.cues.map((c) => '<div class="cue"><small>' + stamp(c.from).replace(',', '.') + '</small>' + pill(c.name) + '<span>' + esc(c.text) + '</span></div>').join('')}
       ${sounds.map((a) => pill(t('effect') + ' · ' + asset(a.uid)?.name + ' +' + a.offset / 1000 + t('sec'))).join('')}</div>
       <div class="actions">${e.cues.length ? btn('mixDirect:' + e.index, directionFor(state.mix, e) ? 'directed' : 'directShot', 'accent') : ''}${btn('up:' + e.shot.id, 'up', 'square', 'up', !e.index)}${btn('down:' + e.shot.id, 'down', 'square', 'down', e.index === entries.length - 1)}${btn('shot:' + e.shot.id, 'modify')}${btn('vTakes:' + e.target, 'takes')}</div></article>`
      })
      .join('')
    return (
      headings('sequence', btn('mixSrt', 'downloadSrt') + btn('mixDub', 'renderVoice', 'accent', '', !!active())) +
      diagram(entries, sum) +
      '<div class="edit-strip">' +
      entries
        .map(
          (e) =>
            `<button type="button" class="${cut(e) ? 'accent' : ''}" data-action="shot:${e.shot.id}">${e.index + 1} · ${e.shot.seconds}${t('sec')}</button>`,
        )
        .join('') +
      '</div>' +
      '<small>' +
      t('cutHelp') +
      ' · ' +
      clock(sum) +
      '</small><section class="rows cut-list">' +
      content +
      '</section>'
    )
  }
  function history() {
    return state.masters.length
      ? '<section class="rows master-list">' +
          state.masters
            .map((row) => {
              const movie = row.mime === 'video/mp4'
              const name = esc(row.title.replace(/[\\/:*?"<>|]/g, '-')) + '-' + row.uid.slice(0, 8)
              return `<article class="row"><div class="grow"><h3>${esc(row.title)} · ${t(movie ? 'masterVideo' : 'masterAudio')}</h3>
       <small>${new Date(row.created).toLocaleString('zh-CN')} · ${clock(row.seconds * 1000)} · ${t(row.state === 'ready' ? 'postDone' : row.state)}</small>
       ${row.error ? '<p class="art-warning">' + t(row.error) + (row.done < row.total ? ' · ' + t('shot') + ' ' + (row.done + 1) : '') + '</p>' : ''}
       ${row.state === 'ready' ? '<div class="actions"><a href="' + url(row.uid) + '" download="' + name + (movie ? '.mp4' : '.m4a') + '">' + t('download') + '</a><a href="' + url(row.uid) + '&srt=1" download="' + name + '.srt">' + t('downloadSrt') + '</a></div>' : ''}</div>
       ${row.state === 'ready' ? (movie ? '<video controls playsinline preload="metadata" src="' + url(row.uid) + '"></video>' : '<audio controls preload="metadata" src="' + url(row.uid) + '"></audio>') : ''}
       ${row.state !== 'running' ? btn('mixDelete:' + row.uid, 'delete', 'danger') : ''}</article>`
            })
            .join('') +
          '</section>'
      : empty('masterEmpty')
  }
  function studio() {
    const { ep, p } = current()
    if (!state) return headings('finish', btn('mixRefresh', 'refreshArt'))
    const entries = ep ? timeline(p, [ep]) : []
    const job = active()
    const tabs = ['sequence', 'actors', 'audioPage', 'masters']
    const progress = job
      ? `<div class="post-progress"><strong>${t(job.stage)} · ${job.done} / ${job.total}</strong>
      <progress value="${job.done}" max="${job.total}"></progress>${btn('mixStop:' + job.uid, 'postCancel')}</div>`
      : ''
    return (
      headings(
        'finish',
        btn('mixRefresh', 'refreshArt') +
          btn('mixConfig', 'postOptions') +
          btn('mixAll', 'joinAll', 'accent', '', !!job) +
          btn('mixMovie', 'exportEpisode', 'primary', 'export', !!job || !entries.length),
      ) +
      (ep ? picker() : '') +
      `<section class="paper post-summary">
       <div class="line"><h3>${t('postReady')} ${entries.filter(cut).length} / ${entries.length} · ${clock(entries.at(-1)?.end ?? 0)}</h3>
       <div class="actions">${pill(state.ffmpeg ? 'FFmpeg' : t('ffMissing'))}${pill(state.mix.quality)}${pill(t(state.mix.dub ? 'postDub' : 'noDub'))}${pill(t(state.mix.burn ? 'postBurn' : 'noSubs'))}</div></div>
       <small>${t('renderHelp')}</small>${progress}
       ${pollError ? '<p class="art-warning">' + t('postPoll') + '</p>' : ''}
       </section><div class="actions post-tabs">${tabs.map((k) => btn('mixTab:' + k, k, k === tab ? 'accent' : '')).join('')}</div>` +
      { sequence: () => sequencePage(entries), actors, audioPage, masters: history }[tab]()
    )
  }
  async function start(mode, all = false) {
    const { p, ep } = current()
    if (!state.ffmpeg) throw new Error('ffMissing')
    const episodes = all ? p.episodes : ep ? [ep] : []
    if (!episodes.length || episodes.some((e) => !e.shots.length)) throw new Error('postEmpty')
    const entries = timeline(p, episodes)
    if (mode === 'movie' && !entries.every(cut)) throw new Error('postMissing')
    const used = new Set(entries.flatMap((e) => e.cues.map((c) => c.role)))
    const cloud = profiles().filter((v) => used.has(v.role) && v.engine !== 'windows')
    if ((mode === 'dub' || state.mix.dub) && cloud.length) {
      if (cloud.some((v) => v.engine === 'minimax') && !state.miniKeyed) throw new Error('miniKey')
      if (cloud.some((v) => v.engine === 'doubao') && !secret && !state.keyed) throw new Error('voiceKey')
      if (!confirm(t('cloudCost'))) return
    }
    const result = await api({
      ...args(),
      op: 'postStart',
      episode: all ? 'all' : ep.id,
      mode,
      key: secret,
      sources: mode === 'movie' ? entries.map((e) => cut(e).uid) : [],
    })
    tab = 'masters'
    update(result)
    render(true)
  }
  async function action(key, id) {
    switch (key) {
      case 'mixRefresh':
        await load(current().record.id)
        return render(true)
      case 'mixConfig':
        return configure()
      case 'mixTab':
        tab = id
        return render(true)
      case 'mixDirect':
        return direct(Number(id))
      case 'mixActor':
        return editVoice(Number(id))
      case 'mixTry':
        return listen(Number(id))
      case 'mixUpload':
        return importSound()
      case 'mixEdit':
        return track(null, Number(id))
      case 'mixUse':
        return track(id)
      case 'mixDrop':
        return save((m) => m.tracks.splice(Number(id), 1))
      case 'mixRemove':
        if (confirm(t('removeSound'))) return change({ op: 'postRemove', uid: id })
        return
      case 'mixSrt':
        return download()
      case 'mixDub':
        return start('dub')
      case 'mixMovie':
        return start('movie')
      case 'mixAll':
        return start('movie', true)
      case 'mixStop':
      case 'mixDelete':
        if (!confirm(t(key === 'mixStop' ? 'cancelMix' : 'removeMaster'))) return
        update(await api({ op: key === 'mixStop' ? 'postStop' : 'postDelete', id: project, uid: id }))
        return render(true)
    }
  }
  return {
    studio,
    action,
    load,
    reset,
    showingMasters: () => tab === 'masters',
    notifyClips: (clips) => {
      if (state) state.cuts = clips.filter((c) => c.pinned)
    },
  }
}
