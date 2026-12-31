/** Resolve the same targets and reference order for preview and submission. */
import { positive } from './model.mjs'

/** @param {object} p Project.
 * @param {string} key Relative target key, including episode for shots.
 * @returns Picture subject or undefined after removal.
 */
export function subject(p, key) {
  const [kind, id, shot] = key.split('/')
  if (kind === 'shots') return p.episodes.find((e) => e.id === id)?.shots.find((s) => s.id === shot)
  if (kind === 'characters' || kind === 'scenes') return p[kind].find((a) => a.id === id)
}

/** @param {object} p Project.
 * @param {string} key Target key.
 * @param {object[]} gallery Saved versions for this project.
 * @returns Named slots ordered by cast and then location.
 */
export function slots(p, key, gallery) {
  const item = subject(p, key)
  const keys = key.startsWith('shots/')
    ? [...item.cast.map((id) => 'characters/' + id), ...(item.scene ? ['scenes/' + item.scene] : [])]
    : [key]
  return keys.map((target) => ({
    target,
    name: subject(p, target).name,
    picture: gallery.find((x) => x.target === target && x.pinned)?.uid,
  }))
}

/** @param {object} p Project.
 * @param {string} key Target key.
 * @param {object[]} refs Reference slots actually sent to the model.
 * @param {string} extra User direction.
 * @returns Text passed to the image provider.
 */
export function direction(p, key, refs, extra) {
  const item = subject(p, key)
  const base = key.startsWith('shots/')
    ? positive(p, item)
    : [
        p.format,
        p.style,
        item.name,
        item.notes,
        item.visual,
        key.startsWith('characters/')
          ? '角色定妆照，单人全身，面部清晰，完整服装和发型，干净背景'
          : '场景设定图，环境全景，清晰呈现空间布局、材质和光源，无人物',
      ]
        .filter(Boolean)
        .join('；')
  return [
    base,
    '画幅 ' + p.aspect,
    ...refs.map(
      (ref, i) =>
        '参考图 ' +
        (i + 1) +
        ' ' +
        ref.name +
        (ref.target.startsWith('characters/')
          ? '，保持此角色的面部、发型、服装和体型一致'
          : '，沿用该场景的空间布局与光色'),
    ),
    extra,
    '单幅画面，无字幕、文字和水印',
  ]
    .filter(Boolean)
    .join('\n')
}
