import { posix } from 'node:path'

// Project Markdown uses inline links. Keep line numbers for actionable diagnostics.
export function localLinks(path, body) {
  const links = []
  let fence
  for (const [i, line] of body.split('\n').entries()) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = undefined
      continue
    }
    if (fence) continue
    const text = line.replace(/`[^`]*`/g, '')
    for (const [, url] of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      if (/^(?:https?:|mailto:|#)/i.test(url)) continue
      const raw = url.split(/[?#]/)[0].replace(/^<(.+)>$/, '$1')
      let file
      try {
        file = decodeURIComponent(raw)
      } catch {
        throw new Error(`${path}:${i + 1} 链接编码无效：${url}`)
      }
      const target = posix.join(posix.dirname(path), file)
      if (posix.isAbsolute(file) || target === '..' || target.startsWith('../')) {
        throw new Error(`${path}:${i + 1} 请使用仓库内的相对路径：${url}`)
      }
      links.push({ target, line: i + 1 })
    }
  }
  return links
}
