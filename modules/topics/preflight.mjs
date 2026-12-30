import { defaults } from './preferences.mjs'

import { collectionIssue, isValidSource } from './dates.mjs'
export { localDay, collectionIssue, isValidSource } from './dates.mjs'
export { reviewLabel } from './labels.mjs'

function dimension(key, label, weight, min, question, descriptions) {
  const middle = min ?? 50
  const bands = ['90–100', '70–89', middle + '–69', '0–' + (middle - 1)]
  const rubric = descriptions.map((text, i) => [bands[i], text])
  return { key, label, weight, min, question, rubric }
}

export const topicDimensions = [
  dimension('demand', '用户需求', 20, 60, '用户为什么要看？', [
    '高频刚需或强热点痛点，有明确搜索/提问证据',
    '目标人群普遍关心，有可验证的同类反馈',
    '有一定兴趣，但需求偏弱或场景较窄',
    '需求模糊或仅创作者自嗨（未过门槛，暂缓）',
  ]),
  dimension('fit', '账号匹配', 15, 60, '为什么适合这个账号做？', [
    '高度契合账号定位、人设与核心系列，可延续更新',
    '符合目标粉丝兴趣，能强化账号辨识度',
    '基本沾边，但需调整叙述视角贴合账号',
    '偏离定位，容易造成人群发散（未过门槛，暂缓）',
  ]),
  dimension('emotion', '情绪传播', 15, null, '用户为什么愿意分享？', [
    '强共鸣/反差/惊叹/焦虑化解，天然具备转发理由',
    '有清晰情绪钩子，适合讨论或转发给朋友',
    '情绪平缓，主要靠实用信息支撑',
    '平淡陈述，缺乏记忆点',
  ]),
  dimension('value', '内容价值', 15, 50, '看完能获得什么？', [
    '可直接照做的结论/方案/新视角，收藏价值极高',
    '信息完整可靠，能帮观众做判断或避坑',
    '有一定启发，但论据或实操细节偏薄',
    '缺少增量信息或结论空泛（未过门槛，需补内容）',
  ]),
  dimension('differentiation', '原创差异化', 15, 50, '为什么值得看我们的版本？', [
    '独到视角、一手实测、强角色演绎或全新视觉表达',
    '有明显改编重组、本土案例或对比拆解',
    '结构清晰但观点与常见版本接近',
    '同质化复述或搬运感重（未过门槛，需重设角度）',
  ]),
  dimension('growth', '涨粉潜力', 10, null, '看完为什么愿意关注？', [
    '明确展示账号独特能力，能形成系列追更预期',
    '观众会期待下一期同类内容或方法更新',
    '单条可看但缺乏持续关注理由',
    '一次性消费，难以转化为粉丝',
  ]),
  dimension('timeliness', '时效趋势', 5, null, '为什么现在做？', [
    '正值发酵期或关键节点，窗口清晰',
    '近期热议或常青趋势正在上升',
    '常青选题，不受发布时间强限制',
    '明显过气或已错失讨论窗口',
  ]),
  dimension('interaction', '互动潜力', 5, null, '为什么愿意参与讨论？', [
    '天然存在观点选择、经验补充或吐槽空间',
    '容易引发评论提问或投票站队',
    '可设计轻互动引导，但自发讨论一般',
    '看完即走，缺少讨论抓手',
  ]),
]

export const v2Weights = Object.fromEntries(topicDimensions.map((d) => [d.key, d.weight]))
export const legacyWeights = {
  demand: 20,
  emotion: 15,
  headline: 15,
  value: 15,
  timeliness: 10,
  coverage: 10,
  interaction: 10,
  differentiation: 5,
}
export const legacyLabels = {
  demand: '需求',
  emotion: '情绪',
  headline: '标题',
  value: '价值',
  timeliness: '时效',
  coverage: '覆盖',
  interaction: '互动',
  differentiation: '差异化',
}

const scoreGrades = [
  [90, 'S', '优先制作'],
  [80, 'A', '进入制作候选'],
  [70, 'B', '优化后复评'],
  [60, 'C', '选题储备'],
  [0, 'D', '暂不投入'],
]

export function gradeFor(score) {
  if (score == null || !Number.isFinite(score)) return { grade: null, action: '评分不完整' }
  const found = scoreGrades.find(([min]) => score >= min) || scoreGrades.at(-1)
  return { grade: found[1], action: found[2] }
}

const reason = { demand: '需求', fit: '账号匹配', value: '价值', differentiation: '差异化' }
const fix = { value: '需补内容', differentiation: '需重设角度' }
const validScore = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100

export function evaluateCandidate(row, { now = new Date(), maxAgeDays = 14 } = {}) {
  const flags = []
  const gateFailures = []
  const hasV2Field = row.fit != null || row.growth != null
  const hasLegacyOnly = row.headline != null || row.coverage != null
  const isLegacy = row.score_version !== 2 && !hasV2Field && hasLegacyOnly
  const version = isLegacy ? 'v1' : 'v2'
  const weightMap = isLegacy ? legacyWeights : v2Weights
  const dims = Object.entries(weightMap)

  const manual = row.preset != null && dims.every(([name]) => row[name] == null)
  const score = manual
    ? validScore(row.preset)
      ? Math.round(row.preset * 10) / 10
      : null
    : dims.every(([name]) => validScore(row[name]))
      ? Math.round(dims.reduce((sum, [key, w]) => sum + w * row[key], 0) / 10) / 10
      : null

  if (row.banned) flags.push('已排除')
  if (!isValidSource(row.source_url || '')) flags.push('需补来源')
  if (!['A', 'B'].includes(row.grade)) flags.push('需复核证据')
  if (row.needs_quota == null) flags.push('额度未知')
  else if (row.needs_quota && !row.quota_approved) flags.push('需确认额度')
  if (row.format === 'A' && !row.material_ready) flags.push('素材待核实')
  const issue = collectionIssue(row.collected, now, maxAgeDays)
  if (issue) flags.push(issue)
  if (manual) flags.push('原表预置分，需按 V2 重评')
  else if (isLegacy) flags.push('旧口径，缺账号匹配与涨粉分')
  if (score == null) flags.push('评分不完整')

  for (const dim of topicDimensions) {
    if (dim.min == null) continue
    const val = row[dim.key]
    if (validScore(val) && val < dim.min) {
      const msg = reason[dim.key] + '不足（<' + dim.min + '），' + (fix[dim.key] || '暂缓')
      gateFailures.push(msg)
      flags.push(msg)
    }
  }

  const { grade, action } = gradeFor(score)
  const eligible = flags.length === 0 && score != null && score >= 60
  return {
    version,
    legacy: isLegacy,
    score,
    grade,
    action,
    manual,
    flags,
    gateFailures,
    eligible,
    label: flags.length ? flags.join(' · ') : grade + ' 级 · ' + action,
  }
}

export function rankedCandidates(items, opts) {
  return items
    .filter((r) => r.batch === '候选')
    .map((row) => ({ row, ...evaluateCandidate(row, opts) }))
    .sort(
      (a, b) =>
        Number(b.eligible) - Number(a.eligible) ||
        (b.score ?? -1) - (a.score ?? -1) ||
        a.flags.length - b.flags.length,
    )
}

function inspectScript({
  title = '',
  text = '',
  tags = '',
  branded = false,
  options = defaults(branded ? 'molicat' : 'standard'),
}) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
  const issues = []
  if (!title.trim()) issues.push('还没有标题')
  if (!lines.length) issues.push('还没有口播稿')
  const readings = [
    ...new Set(
      text.match(
        /(?:[a-zA-Z]+[- ]?)?\d+(?:\.\d+)+%?|\d+(?:%|[pP]\b)|\b[A-Z][A-Za-z]*[A-Z][A-Za-z]*\b/g,
      ) || [],
    ),
  ]
  if (readings.length) issues.push('配音前确认读法 · ' + readings.join('、'))
  const topics = [...tags.matchAll(/#([^\s#]+)/g)].map((m) => m[1])
  if (new Set(topics).size < topics.length) issues.push('有重复话题')
  {
    const { titleLimit, tagCount, lineLimit, watchWords } = options
    if (titleLimit && charLen(title) > titleLimit) issues.push('标题超过 ' + titleLimit + ' 字')
    if (tagCount && topics.length !== tagCount)
      issues.push('当前 ' + topics.length + ' 个话题，账号参考为 ' + tagCount + ' 个')
    const long = lines
      .map((x, i) => (lineLimit && charLen(x) > lineLimit ? i + 1 : null))
      .filter(Boolean)
    if (long.length) issues.push('字幕超过 ' + lineLimit + ' 字的行 · ' + long.join('、'))
    const risky = watchWords.filter((w) => text.includes(w))
    if (risky.length) issues.push('复核账号用语 · ' + risky.join('、'))
  }
  const fact = lines.find((l) => /\d|结果|发现|实测/.test(l))
  const hooks = [...new Set([lines[0], fact, lines.find((l) => /[?？]/.test(l))].filter(Boolean))]
  return {
    title,
    lines,
    options,
    check: { issues, hooks, chars: charLen(text), lines: lines.length },
  }
}

export function preflight(input) {
  return inspectScript(input).check
}

const clampScore = (n) => Math.max(0, Math.min(100, n))
const charLen = (s) => Array.from((s || '').replace(/\s+/g, '')).length

// Rule-based script stage pre-evaluation. Never claims semantic AI judgment.
export function evaluateScript(input = {}) {
  const { title, lines, options, check } = inspectScript(input)
  const notes = []

  // 1. Hook (30%)
  let hook = 0
  if (lines.length) {
    const first = lines[0]
    const n = charLen(first)
    hook = 55
    if (n >= 4 && n <= 22) hook += 15
    else if (n > 22 && n <= 32) hook += 5
    else if (n > 32) {
      hook -= 10
      notes.push('首句超过 32 字，建议压缩到 22 字内')
    }
    if (/[?？]/.test(first)) hook += 12
    if (/\d|结果|发现|实测|别再|不要|为什么|竟然|差距|避坑|对比/.test(first)) hook += 18
    if (hook < 70) notes.push('开头钩子偏弱，可加入数字、反差、结果或提问')
  } else {
    notes.push('补充口播稿后才能评估开头钩子')
  }
  hook = clampScore(hook)

  // 2. Headline (25%) — moved here from topic scoring
  let headline = 0
  const t = title.trim()
  if (t) {
    const tn = charLen(t)
    headline = 55
    if (options.titleLimit) {
      if (tn <= options.titleLimit && tn >= 5) headline += 20
      else if (tn > options.titleLimit) {
        headline -= 10
        notes.push('标题超出账号字数参考（' + options.titleLimit + ' 字）')
      }
    } else if (tn >= 6 && tn <= 26) {
      headline += 20
    } else if (tn > 36) {
      headline -= 10
      notes.push('标题偏长，建议提炼核心信息到 26 字以内')
    }
    if (/\d|%|对比|实测|清单|避坑|教程|为什么|怎么|？|\?/.test(t)) headline += 25
    else notes.push('标题缺少具体结果、数字或疑问抓手')
  } else {
    notes.push('尚未填写标题')
  }
  headline = clampScore(headline)

  // 3. Information density & evidence (25%)
  let density = 0
  if (lines.length) {
    const factLines = lines.filter((l) => /\d|结果|发现|实测|步骤|方法|案例|数据|对比/.test(l))
    const ratio = factLines.length / lines.length
    density = 45
    if (lines.length >= 3) density += 15
    if (factLines.length >= 1) density += 20
    if (ratio >= 0.25) density += 20
    else if (factLines.length === 0) notes.push('缺少具体数据、实测或步骤句，信息密度偏低')
    if (check.chars < 40) {
      density = Math.max(0, density - 20)
      notes.push('口播正文偏短（少于 40 字）')
    }
  }
  density = clampScore(density)

  // 4. Pacing & compliance (20%)
  let pacing = lines.length ? 100 : 0
  if (lines.length) {
    const overLines = check.issues.find((x) => x.startsWith('字幕超过'))
    if (overLines) pacing -= 20
    if (check.issues.some((x) => x.startsWith('复核账号用语'))) pacing -= 25
    if (check.issues.includes('有重复话题')) pacing -= 15
    if (check.issues.some((x) => x.includes('话题，账号参考为'))) pacing -= 10
    if (check.issues.some((x) => x.startsWith('配音前确认读法'))) pacing -= 5
    const longWithoutBreak = lines.filter((l) => charLen(l) > 28).length
    if (!options.lineLimit && longWithoutBreak > 0) {
      pacing -= Math.min(25, longWithoutBreak * 8)
      notes.push('有 ' + longWithoutBreak + ' 行超过 28 字，建议拆分提升节奏')
    }
  }
  pacing = clampScore(pacing)

  const hasContent = Boolean(t || lines.length)
  const score = hasContent
    ? Math.round((hook * 30 + headline * 25 + density * 25 + pacing * 20) / 10) / 10
    : null
  const { grade, action } = gradeFor(score)
  return {
    score,
    grade,
    action,
    dims: [
      { key: 'hook', label: '开头钩子', weight: 30, score: hook },
      { key: 'headline', label: '标题质量', weight: 25, score: headline },
      { key: 'density', label: '信息密度', weight: 25, score: density },
      { key: 'pacing', label: '节奏合规', weight: 20, score: pacing },
    ],
    notes: [...new Set(notes)],
    preflight: check,
  }
}

// Objective final-cut readiness check. Separate from human approval & publishing authorization.
export function evaluateDelivery({ version, openCount = 0, motion = null, options = defaults() }) {
  const blockers = []
  const warnings = []
  const expectedRatio =
    options.ratio && options.ratio !== 'source'
      ? { vertical: 9 / 16, horizontal: 16 / 9, square: 1 }[options.ratio]
      : null

  // 1. Video specs (30%)
  let video = 0
  if (version?.width > 0 && version?.height > 0) {
    video = 60
    const shortEdge = Math.min(version.width, version.height)
    if (shortEdge >= 1080) video += 20
    else if (shortEdge >= 720) video += 12
    else if (shortEdge >= 480) video += 5
    if (version.fps >= 24) video += 10
    else if (version.fps > 0) video += 5
    if (
      expectedRatio &&
      !version.local &&
      Math.abs(version.width / version.height - expectedRatio) > 0.01
    ) {
      video -= 15
      warnings.push('画幅与账号默认设置不一致')
    } else if (version.fps > 0) {
      video += 10
    }
  } else {
    blockers.push('缺少有效画面尺寸')
  }
  video = clampScore(video)

  // 2. Audio & duration (20%)
  let audio = 0
  if (version?.duration > 0) audio += 50
  else blockers.push('时长异常')
  if (version?.audio === true) audio += 50
  else if (version?.audio === false) blockers.push('成片无音轨')
  else {
    audio += 20
    blockers.push('音轨待核实')
  }

  // 3. Captions (25%)
  const hasCues = Boolean(version?.cues && version.cues.trim())
  const captions = version?.burned ? 100 : hasCues ? 90 : 30
  if (!version?.burned && !hasCues) blockers.push('尚未附加字幕')

  // 4. Review & static frame check (25%)
  let review = openCount === 0 ? 100 : Math.max(0, 100 - openCount * 30)
  if (openCount > 0) blockers.push('仍有 ' + openCount + ' 条未处理的修改笔记')
  if (motion && motion.stillPercent != null) {
    if (options.stillHigh && motion.stillPercent >= options.stillHigh) {
      review -= 30
      warnings.push('静止画面占比偏高（' + motion.stillPercent + '%）')
    } else if (options.stillWarn && motion.stillPercent >= options.stillWarn) {
      review -= 12
      warnings.push('请复核静止画面占比（' + motion.stillPercent + '%）')
    }
  }
  review = clampScore(review)

  const score = Math.round((video * 30 + audio * 20 + captions * 25 + review * 25) / 10) / 10
  const ready = blockers.length === 0
  return {
    score,
    grade: gradeFor(score).grade,
    action: !ready ? '待处理问题' : warnings.length ? '建议复核' : '可以审片',
    ready,
    blockers,
    warnings,
    dims: [
      { key: 'video', label: '画面规格', weight: 30, score: video },
      { key: 'audio', label: '音轨时长', weight: 20, score: audio },
      { key: 'captions', label: '字幕完整', weight: 25, score: captions },
      { key: 'review', label: '审片检测', weight: 25, score: review },
    ],
  }
}
