import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { registry } from '../storage/accounts.mjs'
import { python, root, runtimeEnv } from '../tools/runtime.mjs'

export const version = 'a'.repeat(36)
export const episode = 'test-episode'
export function offline(scenario = 'ok') {
  return () =>
    spawn(python, ['-IB', 'tests/douyin_fixture.py', scenario], {
      cwd: root,
      env: runtimeEnv(),
      stdio: ['pipe', 'pipe', 'inherit'],
    })
}
export function seed(data) {
  const accounts = registry(data)
  const create = (name) =>
    accounts.create(name, (dir, db) => {
      db.prepare('INSERT INTO episodes(id,position,title,stage,created) VALUES (?,0,?,?,?)').run(
        episode,
        '同名测试成片'.repeat(8),
        '待编排',
        new Date().toISOString(),
      )
      const base = join(dir, 'renders', version)
      mkdirSync(base, { recursive: true })
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=navy:s=320x180:d=1:r=12',
        '-c:v',
        'libx264',
        join(base, 'preview.mp4'),
      ])
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=180x320',
        '-frames:v',
        '1',
        join(base, 'cover.png'),
      ])
      const second = join(dir, 'renders', 'b'.repeat(36))
      mkdirSync(second)
      copyFileSync(join(base, 'preview.mp4'), join(second, 'preview.mp4'))
      for (const render of [base, second])
        writeFileSync(
          join(render, 'render.json'),
          JSON.stringify({ type: 'captions', episode, name: '同名测试成片', created: Date.now() }),
        )
    }).id
  try {
    return [create('工作台测试甲'), create('工作台测试乙')]
  } finally {
    accounts.close()
  }
}
