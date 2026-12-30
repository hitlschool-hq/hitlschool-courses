// Offline content checks for a course package (run by scripts/check.mjs before any import).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { VIDEO_FILE_ATTRS, artRef, assetPath, courseLinks, eachPageDoc, walk } from './content.mjs'
import { VIDEO, isWebm, mp4Info, parseVtt } from './video.mjs'

// Videos count as their running time (from the MP4 header); a YouTube video counts its durationSeconds, else 1 minute.
export const READING = { wordsPerMinute: 180, perImage: 0.3, perDataCard: 0.5, perQuestion: 0.4, perUnknownVideo: 1, maxMinutes: 15 }
export const SVG = { minFontRatio: 1 / 26, maxWords: 25, maxBytes: 60 * 1024 }
export const CODE_LINE_MAX = 62
const STRICT = (slug) => slug.startsWith('hitl-basics-') // the five basics courses follow every rule strictly

const words = (text) => (String(text).match(/[\p{L}\p{N}][\p{L}\p{N}'’.,%-]*/gu) ?? []).length

function textOf(node, { skipCode = true } = {}) {
  const parts = []
  walk(node, (n) => { if (n.type === 'text' && typeof n.text === 'string') parts.push(n.text) })
  if (skipCode && node.type === 'codeBlock') return ''
  return parts.join(' ')
}

/** Words of prose in a page (code blocks / data cards excluded; they are counted separately). */
export function proseWords(doc) {
  let count = 0
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'codeBlock' || node.type === 'quiz') return
    if (node.type === 'text') count += words(node.text)
    if (node.type === 'image' && node.attrs?.caption) count += words(node.attrs.caption)
    for (const child of node.content ?? []) visit(child)
  }
  visit(doc)
  return count
}

// ---------------------------------------------------------------- SVG

export function inspectSvg(source) {
  const problems = []
  const viewBox = source.match(/<svg\b[^>]*\bviewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i)
  const width = viewBox ? Number(viewBox[3]) : null
  const height = viewBox ? Number(viewBox[4]) : null
  if (!viewBox) problems.push('no viewBox on <svg>')
  if (!/<title\b[^>]*>[^<]+<\/title>/i.test(source)) problems.push('no <title>')
  if (/<script\b/i.test(source)) problems.push('contains <script>')
  if (/<foreignObject\b/i.test(source)) problems.push('contains <foreignObject>')
  if (/\son[a-z]+\s*=/i.test(source)) problems.push('contains an on* event attribute')
  if (/<!ENTITY|<!DOCTYPE/i.test(source)) problems.push('contains a DOCTYPE/ENTITY')
  for (const m of source.matchAll(/\b(?:xlink:)?href\s*=\s*["']([^"']*)["']/gi)) {
    if (!m[1].startsWith('#')) problems.push(`external href ${m[1].slice(0, 60)}`)
  }
  if (/url\(\s*["']?\s*(?![#"'\s])/i.test(source)) problems.push('external url() reference')
  if (/@import/i.test(source)) problems.push('contains @import')

  const sizes = []
  for (const m of source.matchAll(/font-size\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/gi)) sizes.push(Number(m[1]))
  for (const m of source.matchAll(/font-size\s*:\s*([\d.]+)(?:px)?/gi)) sizes.push(Number(m[1]))
  const minFont = sizes.length ? Math.min(...sizes) : null
  const hasText = /<text\b/i.test(source)
  if (hasText && !sizes.length) problems.push('text without an explicit font-size')

  const texts = [...source.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/gi)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').trim())
  const wordList = texts.join(' ')
  return {
    width,
    height,
    portrait: Boolean(width && height && height > width),
    minFont,
    fontRatio: minFont && width ? minFont / width : null,
    words: words(wordList),
    text: wordList.replace(/\s+/g, ' ').trim(),
    problems,
  }
}

// ---------------------------------------------------------------- JPEG size (SOF marker)

export function jpegSize(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null
  let i = 2
  while (i < buffer.length) {
    if (buffer[i] !== 0xff) { i += 1; continue }
    const marker = buffer[i + 1]
    const len = buffer.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) }
    }
    i += 2 + len
  }
  return null
}

// ---------------------------------------------------------------- stand-alone course rules (revision v2)

export const MATERIALS = { slug: 'learning-materials', title: 'Learning materials', minLinks: 5, maxLinks: 8 }
const RASTER = /\.(jpe?g|png|webp|gif)(\?|$)/i
// Wording that makes the basics courses read as a sequence (the owner wants each course to stand alone).
const SEQUENCE_WORDS = /\b(you are here|next step|first of (the )?five|five (short )?courses|this series|the series|previous course|you'?ve finished)\b/i

// Mentions of the (hidden) Practice section, not the ordinary words "practice world" or "good practice".
const PRACTICE_WORDS = /\bPractice(?: section)?:|\bPractice section\b|\bcoming soon\b|\bpractis?e on HITL School\b/i

const linkHrefs = (node) => {
  const out = []
  walk(node, (n) => { for (const m of n.marks ?? []) if (m.type === 'link') out.push(String(m.attrs?.href ?? '')) })
  return out
}

/**
 * Rules from the owner's revision (2026-12-30): titles never start with a number (the player numbers them);
 * in the basics courses no photos, no series wording, no inline links or "Sources:" lists, and a final
 * "Learning materials" page that holds the only outbound links plus at most one "You might also like" line.
 */
export function standAloneRules(course, { strict = STRICT(course.slug) } = {}) {
  const errors = []
  const numbered = /^\s*\d+[.):]?\s/
  for (const chapter of course.chapters ?? []) {
    if (numbered.test(chapter.title ?? '')) errors.push(`chapter title starts with a number: "${chapter.title}" (the player numbers chapters)`)
    for (const page of chapter.pages ?? []) if (numbered.test(page.title ?? '')) errors.push(`page title starts with a number: "${page.title}"`)
  }
  // The Practice section is hidden for now (owner, 2026-12-30): no course may promise or mention it.
  eachPageDoc(course, (doc, page) => walk(doc, (node) => {
    if (node.type === 'text' && PRACTICE_WORDS.test(node.text ?? '')) errors.push(`page ${page.slug}: do not mention the Practice section ("${node.text.match(PRACTICE_WORDS)[0]}")`)
  }))
  if (!strict) return errors

  if (RASTER.test(String(course.thumbnailUrl ?? ''))) errors.push('cover must be an original illustration (SVG), not a photo')
  const pages = (course.chapters ?? []).flatMap((c) => c.pages ?? [])
  const last = pages[pages.length - 1]
  if (!last || last.slug !== MATERIALS.slug || last.title !== MATERIALS.title || last.kind === 'quiz') {
    errors.push(`the last page must be the "${MATERIALS.title}" lesson (slug ${MATERIALS.slug})`)
  }
  for (const page of pages) {
    const label = `page ${page.slug}`
    const isMaterials = page === last && page.slug === MATERIALS.slug
    walk(page.content, (node) => {
      if (node.type === 'image' && RASTER.test(String(node.attrs?.src ?? ''))) errors.push(`${label}: photos are not allowed; use an original SVG (${node.attrs.src})`)
      if (node.type === 'text' && SEQUENCE_WORDS.test(node.text ?? '')) errors.push(`${label}: wording suggests a course sequence: "${node.text.match(SEQUENCE_WORDS)[0]}"`)
      if (node.type === 'table' && (node.content ?? []).some((row) => (row.content ?? []).length > 2)) errors.push(`${label}: tables have at most 2 columns, so they fit a phone without scrolling`)
      if (node.type === 'paragraph' && /^\s*Sources?:/i.test(textOf(node))) errors.push(`${label}: no "Sources:" lists in lessons (put further reading on ${MATERIALS.title})`)
    })
    if (page.kind === 'quiz') walk(page.content, (node) => {
      if (node.type === 'quiz' && SEQUENCE_WORDS.test(JSON.stringify(node.attrs))) errors.push(`${label}: quiz wording suggests a course sequence`)
    })
    const doc = page.content?.content ?? []
    if (!isMaterials) {
      for (const href of linkHrefs(page.content)) errors.push(`${label}: no links inside lessons (${href.slice(0, 60)}); outbound links belong on ${MATERIALS.title}`)
      continue
    }
    const outbound = linkHrefs(page.content).filter((h) => h.startsWith('https://'))
    if (outbound.length < MATERIALS.minLinks || outbound.length > MATERIALS.maxLinks) errors.push(`${label}: ${outbound.length} links (want ${MATERIALS.minLinks}-${MATERIALS.maxLinks})`)
    const courseLinkBlocks = doc.filter((n) => linkHrefs(n).some((h) => h.startsWith('hitl-course:')))
    if (courseLinkBlocks.length > 1) errors.push(`${label}: at most one "You might also like" line may link another course`)
    for (const block of courseLinkBlocks) {
      if (block !== doc[doc.length - 1] || !/^\s*You might also like/i.test(textOf(block))) errors.push(`${label}: a course link is only allowed in the closing "You might also like" line`)
    }
  }
  return errors
}

// ---------------------------------------------------------------- lesson videos

const VIDEO_TEXT = { title: 200, description: 1000, caption: 300, transcript: 20000 }

/**
 * Checks one `video` / `youtube` node against the files in assets/. Returns its running time in seconds (null if
 * unknown) and the asset files it uses. Course videos are course art only: MP4 (H.264) at most 4 MB, an optional
 * WebM, a poster, and a WebVTT captions file whose cues stay inside the video; plus a title and a transcript.
 */
export function checkVideoNode(node, { course, coursesDir, label, strict, errors, flag }) {
  const attrs = node.attrs ?? {}
  const used = []
  for (const [field, max] of Object.entries(VIDEO_TEXT)) if (String(attrs[field] ?? '').length > max) errors.push(`${label}: video ${field} is over ${max} characters`)
  if (!String(attrs.title ?? '').trim()) errors.push(`${label}: video without a title`)
  if (!String(attrs.transcript ?? '').trim()) errors.push(`${label}: video without a transcript`)
  if (node.type === 'youtube') {
    if (strict) errors.push(`${label}: the basics courses use original videos only (no YouTube)`)
    const ok = /^https:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube-nocookie\.com\/embed\/)[A-Za-z0-9_-]{11}/.test(String(attrs.src ?? ''))
    if (!ok) errors.push(`${label}: invalid YouTube URL ${String(attrs.src ?? '').slice(0, 60)}`)
    return { seconds: Number(attrs.durationSeconds) > 0 ? Number(attrs.durationSeconds) : null, used }
  }
  if (strict && !String(attrs.description ?? '').trim()) flag(`${label}: video without a description (what it shows, for screen readers)`)
  if (!attrs.poster) flag(`${label}: video without a poster image`)
  if (!attrs.captions) errors.push(`${label}: video without captions (a .vtt file in assets/)`)
  if (attrs.captionsLang && !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(attrs.captionsLang)) errors.push(`${label}: invalid captionsLang ${attrs.captionsLang}`)
  let seconds = null
  let captions = null
  for (const [attr, kind] of Object.entries(VIDEO_FILE_ATTRS)) {
    const src = attrs[attr]
    if (!src) continue
    const ref = artRef(src, course.slug, kind)
    if (!ref) { errors.push(`${label}: video ${attr} must be course art in assets/ (${String(src).slice(0, 60)})`); continue }
    if (ref.error) { errors.push(`${label}: ${ref.error}`); continue }
    if (ref.slug !== course.slug) errors.push(`${label}: video ${attr} must be under /course-art/${course.slug}/`)
    const file = assetPath(coursesDir, ref)
    if (!existsSync(file)) { errors.push(`${label}: missing courses/${ref.slug}/assets/${ref.file}`); continue }
    used.push(ref.file)
    const buffer = readFileSync(file)
    if (kind === 'video') {
      if (buffer.length > VIDEO.maxBytes) errors.push(`${ref.file}: ${(buffer.length / 1048576).toFixed(1)} MB (max ${VIDEO.maxBytes / 1048576} MB)`)
      if (ref.file.toLowerCase().endsWith('.mp4')) {
        if (attr !== 'src') errors.push(`${label}: video ${attr} must be the WebM file (the MP4 goes in src)`)
        const info = mp4Info(buffer)
        if (!info) errors.push(`${ref.file}: not an MP4 file`)
        else {
          if (!info.codecs.has('avc1')) errors.push(`${ref.file}: video must be H.264 (avc1), found ${[...info.codecs].join(', ') || 'no codec'}`)
          seconds = info.duration
          if (seconds && seconds > VIDEO.maxSeconds) flag(`${ref.file}: ${seconds.toFixed(0)} s long (keep course videos under ${VIDEO.maxSeconds} s)`)
        }
      } else {
        if (attr !== 'srcWebm') errors.push(`${label}: video src must be the MP4 (H.264) file; put the WebM in srcWebm`)
        if (!isWebm(buffer)) errors.push(`${ref.file}: not a WebM file`)
      }
    }
    if (kind === 'captions') {
      if (buffer.length > VIDEO.maxCaptionBytes) errors.push(`${ref.file}: captions over ${VIDEO.maxCaptionBytes / 1024} KB`)
      captions = parseVtt(buffer.toString('utf8'))
      for (const e of captions.errors) errors.push(`${ref.file}: ${e}`)
    }
  }
  if (attrs.src && !String(attrs.src).split('?')[0].toLowerCase().endsWith('.mp4')) errors.push(`${label}: video src must be an .mp4 (H.264) file`)
  if (seconds && captions?.cues.length) {
    const end = Math.max(...captions.cues.map((c) => c.end))
    if (end > seconds + 0.5) errors.push(`${label}: captions run to ${end.toFixed(1)} s but the video is ${seconds.toFixed(1)} s`)
  }
  if (seconds && attrs.durationSeconds && Math.abs(Number(attrs.durationSeconds) - seconds) > 1) errors.push(`${label}: durationSeconds ${attrs.durationSeconds} but the MP4 is ${seconds.toFixed(1)} s`)
  return { seconds, used }
}

// ---------------------------------------------------------------- the per-course check

/**
 * @returns {{ errors: string[], warnings: string[], info: object }}
 */
export function checkCourse(course, { coursesDir, knownSlugs = new Set(), learningValidate = null }) {
  const errors = []
  const warnings = []
  const strict = STRICT(course.slug)
  const flag = (msg) => (strict ? errors : warnings).push(msg)
  const info = { minutes: 0, pages: [], minFontRatio: null, maxDiagramWords: 0, diagrams: [], links: [], videos: [] }
  const usedAssets = new Set()

  // Cover.
  const cover = artRef(course.thumbnailUrl, course.slug)
  if (cover?.error) errors.push(`cover: ${cover.error}`)
  else if (cover) {
    usedAssets.add(cover.file)
    if (cover.slug !== course.slug) errors.push(`cover must be under /course-art/${course.slug}/`)
    if (!existsSync(assetPath(coursesDir, cover))) errors.push(`cover: missing courses/${cover.slug}/assets/${cover.file}`)
  } else if (strict) errors.push('cover must be a course-art file in assets/')
  if ('rating' in course) errors.push('rating must not be set (public ratings come from reviews)')

  let sumEstimated = 0
  let totalFormula = 0
  eachPageDoc(course, (doc, page) => {
    const label = `page ${page.slug}`
    const isQuiz = page.kind === 'quiz'
    let images = 0
    let cards = 0
    let questions = 0
    let videos = 0
    let videoMinutes = 0

    // Walk with sibling context (photo attribution follows the image).
    const visitChildren = (node) => {
      const kids = node.content ?? []
      kids.forEach((child, i) => {
        if (child.type === 'image') {
          images += 1
          const src = child.attrs?.src
          if (!String(child.attrs?.alt ?? '').trim()) errors.push(`${label}: image without alt text`)
          const ref = artRef(src, course.slug)
          if (ref?.error) errors.push(`${label}: ${ref.error}`)
          else if (!ref) { if (!/^https:\/\//.test(String(src))) errors.push(`${label}: image src must be course art or https: ${src}`) ; else flag(`${label}: external image ${src}`) }
          else {
            usedAssets.add(ref.file)
            if (ref.slug !== course.slug) errors.push(`${label}: image must be under /course-art/${course.slug}/ (got ${ref.slug})`)
            const file = assetPath(coursesDir, ref)
            if (!existsSync(file)) errors.push(`${label}: missing courses/${ref.slug}/assets/${ref.file}`)
            else if (ref.file.toLowerCase().endsWith('.svg')) {
              const svg = inspectSvg(readFileSync(file, 'utf8'))
              const bytes = statSync(file).size
              for (const p of svg.problems) errors.push(`${ref.file}: ${p}`)
              if (bytes > SVG.maxBytes) errors.push(`${ref.file}: ${Math.round(bytes / 1024)} KB (max ${SVG.maxBytes / 1024} KB)`)
              if (svg.fontRatio !== null && svg.fontRatio < SVG.minFontRatio - 1e-9) flag(`${ref.file}: smallest font ${svg.minFont} is below viewBox width/26 (${(svg.width / 26).toFixed(1)})`)
              if (svg.words > SVG.maxWords) flag(`${ref.file}: ${svg.words} words (max ${SVG.maxWords})`)
              if (svg.portrait && child.attrs?.size !== 'macro') flag(`${label}: portrait diagram ${ref.file} must use size "macro"`)
              if (/series-map/.test(ref.file) && child.attrs?.size !== 'macro') flag(`${label}: series map must use size "macro"`)
              if (svg.fontRatio !== null) info.minFontRatio = Math.min(info.minFontRatio ?? 1, svg.fontRatio)
              info.maxDiagramWords = Math.max(info.maxDiagramWords, svg.words)
              info.diagrams.push({ page: page.slug, file: ref.file, viewBox: `${svg.width}x${svg.height}`, size: child.attrs?.size ?? 'full', fontRatio: svg.fontRatio, words: svg.words, text: svg.text })
            } else {
              const dims = /\.jpe?g$/i.test(ref.file) ? jpegSize(readFileSync(file)) : null
              if (dims && dims.width > 1600) flag(`${ref.file}: ${dims.width}px wide (resize to at most 1600)`)
              const next = kids[i + 1]
              const credit = next?.type === 'paragraph' ? textOf(next) : ''
              if (!/(CC[ -]BY|CC0|public domain|licen[cs]e)/i.test(credit)) flag(`${label}: photo ${ref.file} must be followed by an attribution paragraph (author, licence, source)`)
            }
          }
        }
        if (child.type === 'video' || child.type === 'youtube') {
          videos += 1
          const { seconds, used } = checkVideoNode(child, { course, coursesDir, label, strict, errors, flag })
          for (const f of used) usedAssets.add(f)
          videoMinutes += seconds ? seconds / 60 : READING.perUnknownVideo
          info.videos.push({ page: page.slug, file: String(child.attrs?.src ?? '').split('/').pop().split('?')[0], seconds: seconds ? Number(seconds.toFixed(1)) : null })
        }
        if (child.type === 'codeBlock') {
          cards += 1
          const text = (child.content ?? []).map((t) => t.text ?? '').join('')
          for (const line of text.split('\n')) if (line.length > CODE_LINE_MAX) flag(`${label}: code line over ${CODE_LINE_MAX} characters: "${line.slice(0, 40)}…"`)
        }
        if (child.type === 'callout') {
          const first = textOf(child).trim()
          if (!/^[A-Z][\p{L} '’-]{1,60}:/u.test(first)) flag(`${label}: callout should start with its label, e.g. "Common mistakes:" (the site titles every callout "Note")`)
        }
        if (child.type === 'quiz') {
          questions += 1
          const options = child.attrs?.options ?? []
          if (options.length < 3) flag(`${label}: question ${child.attrs?.id} has ${options.length} options (min 3)`)
          if (!options.some((o) => o.correct)) errors.push(`${label}: question ${child.attrs?.id} has no correct option`)
        }
        if (child.type === 'text') {
          for (const mark of child.marks ?? []) {
            if (mark.type !== 'link') continue
            const href = String(mark.attrs?.href ?? '')
            if (!href.startsWith('hitl-course:') && !href.startsWith('https://')) errors.push(`${label}: link must be https:// or hitl-course: (${href.slice(0, 60)})`)
          }
        }
        visitChildren(child)
      })
    }
    visitChildren(doc)

    if (isQuiz) {
      if (strict && questions !== 5) errors.push(`${label}: quiz has ${questions} questions (expected 5)`)
      if (strict && page.passPercent !== 60) errors.push(`${label}: passPercent must be 60`)
    }
    const prose = isQuiz ? 0 : proseWords(doc)
    const formula = prose / READING.wordsPerMinute + READING.perImage * images + READING.perDataCard * cards + READING.perQuestion * questions + videoMinutes
    totalFormula += formula
    sumEstimated += page.estimatedMinutes ?? 0
    const est = page.estimatedMinutes ?? 0
    if (Math.abs(est - formula) > 1.01) flag(`${label}: estimatedMinutes ${est} but the reading formula gives ${formula.toFixed(1)}`)
    info.pages.push({ slug: page.slug, words: prose, images, cards, questions, videos, formula: Number(formula.toFixed(2)), estimatedMinutes: est })
  })
  info.minutes = Number(totalFormula.toFixed(2))
  if (sumEstimated !== course.durationMinutes) flag(`durationMinutes ${course.durationMinutes} differs from the sum of page minutes ${sumEstimated}`)
  if (strict && course.durationMinutes > READING.maxMinutes) errors.push(`durationMinutes ${course.durationMinutes} is over ${READING.maxMinutes}`)
  if (strict && totalFormula > READING.maxMinutes + 1e-9) errors.push(`reading formula gives ${totalFormula.toFixed(1)} minutes (max ${READING.maxMinutes})`)

  for (const e of standAloneRules(course, { strict })) errors.push(e)

  // Links between courses (N6): list them; a target outside this repo may still exist in an environment.
  for (const link of courseLinks(course)) {
    info.links.push(link)
    if (link.invalid) errors.push(`page ${link.page}: malformed course link ${link.href}`)
    else if (!knownSlugs.has(link.slug)) warnings.push(`page ${link.page}: ${link.href} points at a course not in this repo (unlinked if missing at import)`)
  }

  // Unused assets.
  const assetsDir = path.join(coursesDir, course.slug, 'assets')
  if (existsSync(assetsDir)) {
    for (const name of readdirSync(assetsDir)) if (!name.startsWith('.') && !usedAssets.has(name)) warnings.push(`assets/${name} is not used by course.json`)
  }
  if (strict && !existsSync(path.join(coursesDir, course.slug, 'CREDITS.md'))) errors.push('CREDITS.md is missing')

  // Same rules as the server, when the learning checkout is next to this repo.
  if (learningValidate) {
    const asProd = JSON.parse(JSON.stringify(course).replaceAll('"assets/', `"https://hitlschool.ai/course-art/${course.slug}/`))
    const result = learningValidate(asProd, { publish: true })
    for (const e of result.errors ?? []) errors.push(`learning validator: ${e}`)
  }
  return { errors, warnings, info }
}
