import { kinds } from '../modules/topics/commands.mjs'
export const pilot = 'fixture-project'
const now = () => new Date().toISOString()
export function seed(library) {
  const sample = library.projects.find((p) => p.id === pilot)
  const order = sample?.orders.find((o) => o.id === 'fixture-order-001')
  const trial = sample?.exports.find((v) => v.title === '离线样片-纯色-2秒')
  return {
    version: 1,
    revision: 0,
    topics: sample
      ? ['如何拍摄一片树叶', '给落日加字幕', '记录一场雨'].map((title, i) => ({
          title,
          kind: kinds[i],
          hook: '看看第 ' + (i + 1) + ' 个片段',
          audience: '拍摄练习者',
          source: '合成测试素材',
          evidence: '纯色测试片与正弦波',
          timing: '测试用例',
          budget: 8,
          id: 'fixture-topic-' + i,
          status: '候选',
          origin: '本地提案',
          created: now(),
        }))
      : [],
    episodes: sample
      ? [
          {
            id: 'fixture-episode',
            title: '离线样片',
            project: pilot,
            stage: '验证中',
            created: sample.updated ?? now(),
            budget: null,
          },
        ]
      : [],
    fees: order
      ? [
          {
            id: 'fixture-charge',
            episode: 'fixture-episode',
            title: '合成素材测试费用',
            estimate: 2.5,
            actual: null,
            task: order.id,
            status: '待对账',
            created: order.created ?? now(),
          },
        ]
      : [],
    notes: [],
    reviews: trial
      ? [
          {
            id: 'fixture-review',
            episode: 'fixture-episode',
            version: trial.key,
            file: trial.title,
            created: now(),
            result: '候选',
          },
        ]
      : [],
    metrics: [],
  }
}
