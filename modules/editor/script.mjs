// The editor and local agent use the same boundaries, including surrogate pairs.
export function splitScript(script) {
  const lines = []
  for (const chunk of script.split(/\r?\n|(?<=[。！？!?])/u)) {
    let line = ''
    for (const char of chunk.trim()) {
      if (line.length + char.length > 24) {
        lines.push(line)
        line = ''
      }
      line += char
    }
    if (line) lines.push(line)
  }
  return lines
}
