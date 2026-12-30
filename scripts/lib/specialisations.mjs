// Specialisation packages: specialisations/<slug>/specialisation.json (+ assets/cover.svg), checked offline and
// created-or-updated, then published, by the importer. The file is the body of POST /admin-api/learning/specialisations
// except that coursePublicIds are written as "hitl-course:<slug>" (ids differ per environment; the importer resolves them).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { COURSE_LINK, IMAGE_EXTENSIONS, PROD_ART_ORIGIN, hash8 } from './content.mjs'
import { inspectSvg } from './checks.mjs'
import { REPO_ROOT } from './packages.mjs'

export const SPECIALISATIONS_DIR = path.join(REPO_ROOT, 'specialisations')
/** Web path of specialisation art: <web>/course-art/specialisations/<slug>/<file>. */
export const ART_FOLDER = 'specialisations'

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const FIELDS = ['slug', 'name', 'summary', 'domain', 'level', 'format', 'thumbnailUrl', 'certificateLabel', 'objectives', 'companies', 'coursePublicIds']
const LEVELS = ['beginner', 'intermediate', 'advanced']
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function listSpecialisationSlugs(dir = SPECIALISATIONS_DIR) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.') && statSync(path.join(dir, name)).isDirectory())
    .filter((name) => existsSync(path.join(dir, name, 'specialisation.json')))
    .sort()
}

/** Shape check (no network). Returns a list of problems. */
export function validateSpecialisation(spec, { folder } = {}) {
  const errors = []
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return ['specialisation.json must be an object']
  for (const key of Object.keys(spec)) if (!FIELDS.includes(key)) errors.push(`unknown field "${key}" (status is set by the importer, which publishes)`)
  if (!SLUG.test(String(spec.slug ?? ''))) errors.push('slug must be lowercase letters, numbers and hyphens')
  if (folder && spec.slug !== folder) errors.push(`slug "${spec.slug}" must equal its folder name`)
  for (const key of ['name', 'summary', 'domain', 'thumbnailUrl']) if (!String(spec[key] ?? '').trim()) errors.push(`${key} is required`)
  if (String(spec.name ?? '').length > 160) errors.push('name must be 160 characters or fewer')
  if (!LEVELS.includes(spec.level)) errors.push(`level must be ${LEVELS.join(', ')} (lowercase)`)
  for (const key of ['objectives', 'companies']) {
    if (spec[key] !== undefined && (!Array.isArray(spec[key]) || spec[key].some((v) => typeof v !== 'string' || !v.trim()))) errors.push(`${key} must be a list of non-empty strings`)
  }
  const ids = spec.coursePublicIds
  if (!Array.isArray(ids) || !ids.length) errors.push('coursePublicIds must list at least one course')
  else {
    for (const id of ids) if (typeof id !== 'string' || !id.startsWith(COURSE_LINK) || !SLUG.test(id.slice(COURSE_LINK.length))) errors.push(`coursePublicIds entries are "hitl-course:<course slug>": ${JSON.stringify(id)}`)
    if (new Set(ids).size !== ids.length) errors.push('coursePublicIds must be unique')
  }
  return errors
}

/** Returns { specialisations: [{ slug, dir, spec }], errors }. */
export function loadSpecialisations({ dir = SPECIALISATIONS_DIR } = {}) {
  const specialisations = []
  const errors = []
  for (const slug of listSpecialisationSlugs(dir)) {
    let spec
    try {
      spec = JSON.parse(readFileSync(path.join(dir, slug, 'specialisation.json'), 'utf8'))
    } catch (error) {
      errors.push(`specialisation ${slug}: specialisation.json is not valid JSON (${error.message})`)
      continue
    }
    const problems = validateSpecialisation(spec, { folder: slug })
    errors.push(...problems.map((e) => `specialisation ${slug}: ${e}`))
    if (!problems.length) specialisations.push({ slug, dir: path.join(dir, slug), spec })
  }
  return { specialisations, errors }
}

export const courseSlugsOf = (spec) => (spec.coursePublicIds ?? []).map((id) => String(id).slice(COURSE_LINK.length))

/** The cover's file in this repo, from `https://hitlschool.ai/course-art/specialisations/<slug>/<file>`. */
export function coverRef(spec) {
  const prefix = `${PROD_ART_ORIGIN}/course-art/${ART_FOLDER}/${spec.slug}/`
  const src = String(spec.thumbnailUrl ?? '')
  if (!src.startsWith(prefix)) return { error: `thumbnailUrl must be ${prefix}<file> (an original illustration in assets/)` }
  const file = src.slice(prefix.length).split('?')[0]
  if (!SAFE_FILE.test(file) || !IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase())) return { error: `unsafe or non-image cover file: ${src}` }
  if (path.extname(file).toLowerCase() !== '.svg') return { error: 'the cover must be an original SVG illustration, not a photo' }
  return { file }
}

/** Offline checks: shape, learning's own validator (if given), courses exist in courses/, the cover file and its SVG safety. */
export function checkSpecialisation(pkg, { knownCourseSlugs = new Set(), learningValidate = null } = {}) {
  const errors = validateSpecialisation(pkg.spec, { folder: pkg.slug })
  const ref = coverRef(pkg.spec)
  if (ref.error) errors.push(ref.error)
  else {
    const file = path.join(pkg.dir, 'assets', ref.file)
    if (!existsSync(file)) errors.push(`missing cover file specialisations/${pkg.slug}/assets/${ref.file}`)
    else for (const p of inspectSvg(readFileSync(file, 'utf8')).problems) errors.push(`assets/${ref.file}: ${p}`)
  }
  for (const slug of courseSlugsOf(pkg.spec)) if (!knownCourseSlugs.has(slug)) errors.push(`course ${slug} is not in courses/ (archived courses cannot be part of a specialisation)`)
  if (learningValidate) {
    const result = learningValidate({ ...pkg.spec, coursePublicIds: courseSlugsOf(pkg.spec) })
    for (const e of result.errors ?? []) errors.push(`learning validator: ${e}`)
  }
  return errors
}

/** The API body for one environment: cover URL on that web origin (+ ?v=hash), course slugs → public ids. */
export function specialisationBody(pkg, { artOrigin, publicIds }) {
  const ref = coverRef(pkg.spec)
  if (ref.error) return { error: ref.error }
  const file = path.join(pkg.dir, 'assets', ref.file)
  if (!existsSync(file)) return { error: `missing cover file specialisations/${pkg.slug}/assets/${ref.file}` }
  const thumbnailUrl = `${String(artOrigin).replace(/\/$/, '')}/course-art/${ART_FOLDER}/${pkg.slug}/${ref.file}?v=${hash8(file)}`
  const missing = []
  const coursePublicIds = courseSlugsOf(pkg.spec).map((slug) => {
    const id = publicIds?.get(slug)
    if (!id) missing.push(slug)
    return id
  })
  const body = {
    slug: pkg.spec.slug,
    name: pkg.spec.name,
    summary: pkg.spec.summary,
    domain: pkg.spec.domain,
    level: pkg.spec.level,
    format: pkg.spec.format ?? 'Text',
    thumbnailUrl,
    certificateLabel: pkg.spec.certificateLabel ?? '',
    objectives: pkg.spec.objectives ?? [],
    companies: pkg.spec.companies ?? [],
    coursePublicIds,
  }
  return { body, missing, url: thumbnailUrl }
}

/** The server copy differs from what we would send (fields the importer owns only). */
export function specialisationDiffers(server, body) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const pairs = [
    ['name', server.name], ['summary', server.summary], ['domain', server.domain], ['level', server.level],
    ['format', server.format], ['thumbnailUrl', server.thumbnailUrl], ['certificateLabel', server.certificateLabel],
    ['objectives', server.objectives], ['companies', server.companies], ['coursePublicIds', server.courseIds],
  ]
  return pairs.filter(([key, value]) => !same(value, body[key])).map(([key]) => key)
}
