/** Shared first-frame eligibility and video request preview. */
import { positive } from './model.mjs'

/** @param {object} frame Selected picture.
 * @param {boolean} mini Use MiniMax dimensions for H3.
 * @returns Whether the PNG fits the selected service.
 */
export function fitsFrame({ width, height }, mini = false) {
  return (
    Math.min(width, height) >= (mini ? 256 : 300) &&
    Math.max(width, height) <= (mini ? 5760 : 6000) &&
    width / height >= 0.4 &&
    width / height <= 2.5
  )
}

/** @param {object} project Current production.
 * @param {object} shot Storyboard shot.
 * @param {string} extra Motion direction.
 * @returns Provider prompt shown before dispatch.
 */
export function motionPrompt(project, shot, extra) {
  return [
    positive(project, shot),
    '从给定首帧开始，按镜头描述自然运动，保持人物、服饰和环境连续。单一镜头，无字幕。',
    extra,
  ]
    .filter(Boolean)
    .join('\n')
}
