// Offline checks for lesson video files (no ffprobe needed): MP4 box walk (codec + duration), WebM magic, WebVTT cues.

export const VIDEO = { maxBytes: 4 * 1024 * 1024, maxCaptionBytes: 512 * 1024, maxSeconds: 120 }

/** Walk MP4 boxes. Returns { codecs: Set<string>, duration (s) | null, brand } or null if it is not an MP4. */
export function mp4Info(buffer) {
  if (buffer.length < 12 || buffer.toString('latin1', 4, 8) !== 'ftyp') return null
  const brand = buffer.toString('latin1', 8, 12)
  const codecs = new Set()
  let duration = null
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])
  const walkBoxes = (start, end) => {
    let i = start
    while (i + 8 <= end) {
      let size = buffer.readUInt32BE(i)
      const type = buffer.toString('latin1', i + 4, i + 8)
      let header = 8
      if (size === 1 && i + 16 <= end) { size = Number(buffer.readBigUInt64BE(i + 8)); header = 16 }
      if (size === 0) size = end - i
      if (size < header || i + size > end) return
      if (containers.has(type)) walkBoxes(i + header, i + size)
      else if (type === 'mvhd') {
        const version = buffer[i + header]
        const base = i + header + 4
        const timescale = version === 1 ? buffer.readUInt32BE(base + 16) : buffer.readUInt32BE(base + 8)
        const units = version === 1 ? Number(buffer.readBigUInt64BE(base + 20)) : buffer.readUInt32BE(base + 12)
        if (timescale) duration = units / timescale
      } else if (type === 'stsd') {
        // stsd: version/flags (4), entry count (4), then sample entries whose type is the codec (avc1, hvc1, mp4a…).
        const entry = i + header + 8
        if (entry + 8 <= i + size) codecs.add(buffer.toString('latin1', entry + 4, entry + 8))
      }
      i += size
    }
  }
  walkBoxes(0, buffer.length)
  return { brand, codecs, duration }
}

/** True when the file starts with the EBML magic number (WebM / Matroska). */
export const isWebm = (buffer) => buffer.length > 4 && buffer.readUInt32BE(0) === 0x1a45dfa3

const TIME = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})\.(\d{3})$/
const seconds = (t) => {
  const m = t.match(TIME)
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000 : null
}

/** Parse a WebVTT file: { cues: [{ start, end, text }], errors: string[] }. */
export function parseVtt(source) {
  const errors = []
  const cues = []
  const text = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!/^WEBVTT(?:[ \t][^\n]*)?(?:\n|$)/.test(text)) errors.push('does not start with "WEBVTT"')
  const blocks = text.split(/\n{2,}/).slice(1)
  let last = 0
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l !== '')
    if (!lines.length || /^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue
    const timingIndex = lines.findIndex((l) => l.includes('-->'))
    if (timingIndex === -1) { errors.push(`cue without timing: "${lines[0].slice(0, 40)}"`); continue }
    const [a, rest] = lines[timingIndex].split('-->').map((x) => x.trim())
    const b = rest.split(/\s+/)[0]
    const start = seconds(a)
    const end = seconds(b)
    if (start === null || end === null) { errors.push(`bad timing "${lines[timingIndex]}"`); continue }
    if (end <= start) errors.push(`cue ends before it starts at ${a}`)
    if (start < last - 1e-9) errors.push(`cues out of order at ${a}`)
    last = start
    const body = lines.slice(timingIndex + 1).join(' ')
    if (!body.trim()) errors.push(`empty cue at ${a}`)
    if (/<(?!\/?(?:b|i|u|c|v|lang|ruby|rt)\b)[a-z]/i.test(body)) errors.push(`cue at ${a} contains markup other than WebVTT tags`)
    cues.push({ start, end, text: body })
  }
  if (!cues.length) errors.push('has no cues')
  return { cues, errors }
}
