import { spawn } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { readArchive } from './artifacts.mjs'
import { marker, root, snapshotPattern, unbuilt, validVersion } from './runtime.mjs'

const usage = '用法：npm run session:version -- <DSH 导出.zip | session.v4.jsonl | ->'
const unknown = '未知（未记录有效版本指纹）'

// Trust only the active persona block, never user text, tool output, a notice or an unrelated delta.
function personaChange(message) {
  if (message?.role !== 'system' || message.source?.kind !== 'system-prompt') return
  const { sections, reset } = message.source
  if (!Array.isArray(sections)) return unknown
  const selected = sections.filter(s => s?.name === 'deployment:persona-prefix')
  if (!selected.length && !reset) return
  const [section] = selected
  if (selected.length !== 1 || section.state !== 'active' || !Number.isInteger(section.contentIndex)) return unknown
  const block = message.content?.[section.contentIndex]
  if (block?.type !== 'text' || typeof block.text !== 'string') return unknown
  const [line] = block.text.split(/\r?\n/, 1)
  if (line === unbuilt) return '未知（源码或未打包副本）'
  if (!line.startsWith(marker)) return unknown
  const match = /^preset=(team(?:-dev)?) version=(v[\w.-]+) channel=(release|dev) build=([a-f0-9]{12}) runtime=[a-f0-9]{12} workerProtocol=v\d+$/.exec(line.slice(marker.length))
  if (!match || !validVersion(match[2].slice(1))) return unknown
  const [, preset, version, channel, build] = match
  const snapshot = snapshotPattern.exec(version)
  if (channel === 'dev' ? preset !== 'team-dev' || snapshot?.[2] !== build : preset !== 'team' || snapshot) return unknown
  const stem = snapshot ? `team-dev-${snapshot[1]}-h${build}` : `team-preset-${version}`
  return { line, preset, channel, stem }
}

// One complete logical log. Only the last tagged end-seed separates inherited events from this session.
async function changes(input) {
  const rows = []
  let header, preset, inherited = false, next = 0
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    let event
    try { event = JSON.parse(line) } catch { throw new Error('不是完整的 DSH JSONL 日志') }
    if (!header) {
      if (event?.type !== 'session' || event.version !== 4) throw new Error('需要 DSH v4 根会话日志头')
      header = event
      preset = header.agentPreset
      continue
    }
    if (event?.seq !== next++ || typeof event.type !== 'string') throw new Error('会话事件序号不连续或格式错误')
    if (event.type === 'session/end-seed' && event.data?.inherited === true) {
      inherited = true
      rows.length = 0
      preset = header.agentPreset
    }
    if (event.type === 'agent-preset/selected') preset = event.data?.agentPreset
    if (event.type !== 'system/message') continue
    let value = personaChange(event.data?.message)
    if (!value) continue
    if (value.preset && preset && value.preset !== preset) value = '未知（预设与指纹冲突）'
    const key = value.line ?? value
    if (rows.at(-1)?.key !== key) rows.push({ seq: event.seq, key, value })
  }
  if (!header || Boolean(header.isSeeded) !== inherited) throw new Error('缺少会话头或继承边界不符')
  return rows
}

async function readLog(path) {
  if (path === '-') return changes(process.stdin)
  if (!/\.zip$/i.test(path)) return changes(createReadStream(path))
  // The standard export can contain media and other Sessions. Stream just the exact root entry.
  const child = spawn('unzip', ['-p', resolve(path), 'session.v4.jsonl'], { stdio: ['ignore', 'pipe', 'ignore'] })
  const exit = new Promise(resolve => {
    child.once('error', () => resolve(-1))
    child.once('close', resolve)
  })
  try {
    const rows = await changes(child.stdout)
    if (await exit !== 0) throw new Error('导出包读取失败')
    return rows
  } finally {
    if (child.exitCode === null) child.kill()
    if (await exit === -1) throw new Error('需要 unzip；也可直接提供解压后的 session.v4.jsonl')
  }
}

function evidence({ channel, stem, line }) {
  const path = join(root, 'dist', channel, `${stem}.tgz`)
  if (!existsSync(path)) return '未核对：本地无对应归档'
  try {
    return readArchive(path, channel).fingerprint === line ? '与本地归档一致' : '警告：与本地归档不符'
  } catch { return '警告：归档或构建记录校验失败' }
}

async function main([path, ...extra]) {
  if (path === '--help') return console.log(usage)
  if (!path || extra.length) throw new Error(usage)
  const rows = await readLog(path)
  if (!rows.length) console.log(unknown)
  for (const { seq, key, value } of rows) {
    const check = value.line ? ` · ${evidence(value)}` : ''
    console.log(`#${seq} ${key}${check}`)
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(`会话版本检查失败：${error.message}`)
  process.exitCode = 1
})
