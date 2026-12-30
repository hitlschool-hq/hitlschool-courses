// Pure helpers over course.json: image (course art) URLs and course-to-course links.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

/** The origin written in course.json. The importer swaps it for the target environment's web origin. */
export const PROD_ART_ORIGIN = 'https://hitlschool.ai'
export const ART_ORIGINS = { local: 'http://127.0.0.1:4150', prod: PROD_ART_ORIGIN }
export const COURSE_LINK = 'hitl-course:'
export const IMAGE_EXTENSIONS = new Set(['.svg', '.jpg', '.jpeg', '.png', '.webp', '.gif'])
/** Lesson video files kept in assets/ (H.264 MP4 and WebM) and their WebVTT captions. */
export const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm'])
export const CAPTION_EXTENSIONS = new Set(['.vtt'])
export const ART_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS, ...CAPTION_EXTENSIONS])
const KIND_EXTENSIONS = { image: IMAGE_EXTENSIONS, video: VIDEO_EXTENSIONS, captions: CAPTION_EXTENSIONS }
const KIND_LABEL = { image: 'an image', video: 'a video (.mp4, .webm)', captions: 'a WebVTT captions file (.vtt)' }
/** The content type each kind must be served with (checked by the importer's HEAD request). */
export function expectedType(file) {
  const ext = path.extname(String(file).split('?')[0]).toLowerCase()
  if (ext === '.svg') return 'image/svg+xml'
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.vtt') return 'text/vtt'
  return 'image/*'
}

const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/

export const clone = (value) => structuredClone(value)

/** Visit every node of a ProseMirror document (depth first). */
export function walk(node, visit, parent = null) {
  if (!node || typeof node !== 'object') return
  visit(node, parent)
  if (Array.isArray(node.content)) for (const child of node.content) walk(child, visit, node)
}

export function eachPageDoc(course, visit) {
  for (const chapter of course.chapters ?? []) for (const page of chapter.pages ?? []) visit(page.content, page, chapter)
}

/**
 * Where a course.json art URL points in this repository, or null for an external URL.
 * Accepts `https://hitlschool.ai/course-art/<slug>/<file>` and `assets/<file>` (this course). `kind` is the file
 * kind the field expects: image (default), video or captions.
 */
export function artRef(src, courseSlug, kind = 'image') {
  if (typeof src !== 'string' || !src) return null
  let slug
  let file
  const prefix = `${PROD_ART_ORIGIN}/course-art/`
  if (src.startsWith(prefix)) {
    const rest = src.slice(prefix.length).split('?')[0]
    const cut = rest.indexOf('/')
    if (cut < 1) return { error: `course-art URL needs /course-art/<slug>/<file>: ${src}` }
    slug = rest.slice(0, cut)
    file = rest.slice(cut + 1)
  } else if (src.startsWith('assets/')) {
    slug = courseSlug
    file = src.slice('assets/'.length).split('?')[0]
  } else {
    return null
  }
  if (!SAFE_FILE.test(file) || file.includes('..')) return { error: `unsafe course-art file name: ${src}` }
  if (!KIND_EXTENSIONS[kind].has(path.extname(file).toLowerCase())) {
    return { error: kind === 'image' ? `course-art file must be an image (${[...IMAGE_EXTENSIONS].join(', ')}): ${src}` : `course-art file must be ${KIND_LABEL[kind]}: ${src}` }
  }
  return { slug, file }
}

export const assetPath = (coursesDir, ref) => path.join(coursesDir, ref.slug, 'assets', ref.file)

export function hash8(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex').slice(0, 8)
}

/** Video node attributes that hold files, with the kind each must be. */
export const VIDEO_FILE_ATTRS = { src: 'video', srcWebm: 'video', poster: 'image', captions: 'captions' }

/** Every art URL field of a course: covers/avatars, image nodes and video files, as { get, set, where, kind }. */
export function imageSlots(course) {
  const slots = []
  for (const field of ['thumbnailUrl', 'authorAvatarUrl']) {
    if (course[field]) slots.push({ where: field, kind: 'image', get: () => course[field], set: (v) => { course[field] = v } })
  }
  eachPageDoc(course, (doc, page) => walk(doc, (node) => {
    if (node.type === 'image' && node.attrs) slots.push({ where: `page ${page.slug} image`, kind: 'image', get: () => node.attrs.src, set: (v) => { node.attrs.src = v } })
    if (node.type === 'video' && node.attrs) {
      for (const [attr, kind] of Object.entries(VIDEO_FILE_ATTRS)) {
        if (node.attrs[attr]) slots.push({ where: `page ${page.slug} video ${attr}`, kind, get: () => node.attrs[attr], set: (v) => { node.attrs[attr] = v } })
      }
    }
  }))
  return slots
}

/**
 * Rewrite course-art image URLs for a target web origin, with ?v=<sha256-8> of the local file (cache-busting).
 * Returns { course (a copy), urls: [final URLs to HEAD-check], errors }.
 */
export function rewriteArt(input, { origin, coursesDir }) {
  const course = clone(input)
  const urls = []
  const errors = []
  const base = String(origin).replace(/\/$/, '')
  for (const slot of imageSlots(course)) {
    const src = slot.get()
    const ref = artRef(src, course.slug, slot.kind)
    if (!ref) {
      if (slot.kind !== 'image') errors.push(`${slot.where}: video files must be course art in assets/: ${src}`)
      else if (!/^https:\/\//i.test(String(src))) errors.push(`${slot.where}: image must be course art or an https URL: ${src}`)
      else urls.push(src)
      continue
    }
    if (ref.error) { errors.push(`${slot.where}: ${ref.error}`); continue }
    const file = assetPath(coursesDir, ref)
    if (!existsSync(file)) { errors.push(`${slot.where}: missing file courses/${ref.slug}/assets/${ref.file}`); continue }
    const url = `${base}/course-art/${ref.slug}/${ref.file}?v=${hash8(file)}`
    slot.set(url)
    urls.push(url)
  }
  return { course, urls: [...new Set(urls)], errors }
}

/** Parse `hitl-course:<slug>` or `hitl-course:<slug>/<pageSlug>`. */
export function parseCourseLink(href) {
  if (typeof href !== 'string' || !href.startsWith(COURSE_LINK)) return null
  const m = href.slice(COURSE_LINK.length).match(/^([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/([a-z0-9]+(?:-[a-z0-9]+)*))?$/)
  return m ? { slug: m[1], pageSlug: m[2] ?? null } : { invalid: true }
}

const linkMarks = (node) => (node.type === 'text' && Array.isArray(node.marks) ? node.marks.filter((m) => m.type === 'link') : [])

/** All hitl-course links in a course, as [{ href, slug, pageSlug, page }]. */
export function courseLinks(course) {
  const out = []
  eachPageDoc(course, (doc, page) => walk(doc, (node) => {
    for (const mark of linkMarks(node)) {
      const parsed = parseCourseLink(mark.attrs?.href)
      if (parsed) out.push({ href: mark.attrs.href, ...parsed, page: page.slug })
    }
  }))
  return out
}

/** Hrefs that still start with hitl-course: (must be none before anything is sent). */
export function leftoverCourseLinks(course) {
  const out = []
  eachPageDoc(course, (doc) => walk(doc, (node) => {
    for (const mark of linkMarks(node)) if (String(mark.attrs?.href ?? '').startsWith(COURSE_LINK)) out.push(mark.attrs.href)
  }))
  return out
}

function containsUnresolvedDrop(node, isResolved) {
  let found = false
  walk(node, (n) => {
    for (const mark of linkMarks(n)) {
      const parsed = parseCourseLink(mark.attrs?.href)
      if (parsed && mark.attrs?.dropIfMissing && !isResolved(parsed)) found = true
    }
  })
  return found
}

/**
 * Resolve hitl-course links against `index` (slug → publicId) to hitl-web routes:
 * /app/courses/<publicId>[/<pageSlug>]. A missing target loses its link (the text stays); a link with
 * attrs.dropIfMissing removes its whole paragraph (or list item) instead.
 * Returns { course (a copy), resolved: [slug], unresolved: [href], invalid: [href] }.
 */
export function resolveCourseLinks(input, index) {
  const course = clone(input)
  const resolved = new Set()
  const unresolved = []
  const invalid = []
  const lookup = (parsed) => (parsed.invalid ? undefined : index.get(parsed.slug))
  const isResolved = (parsed) => Boolean(lookup(parsed))

  const prune = (node) => {
    if (!Array.isArray(node.content)) return
    node.content = node.content.filter((child) => {
      if (!['paragraph', 'listItem'].includes(child.type)) return true
      if (!containsUnresolvedDrop(child, isResolved)) return true
      return false
    })
    node.content.forEach(prune)
  }

  eachPageDoc(course, (doc) => {
    prune(doc)
    walk(doc, (node) => {
      if (node.type !== 'text' || !Array.isArray(node.marks)) return
      node.marks = node.marks.filter((mark) => {
        if (mark.type !== 'link') return true
        const parsed = parseCourseLink(mark.attrs?.href)
        if (!parsed) return true
        if (parsed.invalid) { invalid.push(mark.attrs.href); return false }
        const publicId = lookup(parsed)
        if (!publicId) { unresolved.push(mark.attrs.href); return false }
        resolved.add(parsed.slug)
        mark.attrs = { href: `/app/courses/${encodeURIComponent(publicId)}${parsed.pageSlug ? `/${parsed.pageSlug}` : ''}` }
        return true
      })
      if (!node.marks.length) delete node.marks
    })
  })
  return { course, resolved: [...resolved], unresolved, invalid }
}
