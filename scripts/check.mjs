#!/usr/bin/env node
// Offline checks for every course package: JSON schema, learning's own validator (when ../hitl-learning is
// checked out next to this repo), images and SVG rules, reading-time formula, links, quizzes.
//
//   node scripts/check.mjs [--only slug,slug] [--words] [--json]
import path from 'node:path'
import { existsSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { checkCourse } from './lib/checks.mjs'
import { COURSES_DIR, REPO_ROOT, listSlugs, loadPackages } from './lib/packages.mjs'
import { SPECIALISATIONS_DIR, checkSpecialisation, loadSpecialisations } from './lib/specialisations.mjs'

const { values } = parseArgs({ options: { only: { type: 'string' }, words: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, 'courses-dir': { type: 'string' }, 'specialisations-dir': { type: 'string' } } })
const coursesDir = values['courses-dir'] ? path.resolve(values['courses-dir']) : COURSES_DIR
const only = values.only ? values.only.split(',') : []

// course.json is checked as production sees it (art on https://hitlschool.ai/course-art/), so the validator's web origin
// must be that origin too (it decides which course-art video URLs are accepted).
process.env.WEB_PUBLIC_URL ??= 'https://hitlschool.ai'
process.env.GATEWAY_PUBLIC_URL ??= 'https://hitlschool.ai'

async function learningValidator(name = 'courseValidators.js', exported = 'validateCourseContentInput') {
  const file = path.join(REPO_ROOT, '..', 'hitl-learning', 'src', 'core', 'validators', name)
  if (!existsSync(file)) return null
  try {
    const mod = await import(pathToFileURL(file).href)
    return mod[exported] ?? null
  } catch (error) {
    console.warn(`(could not load learning's validator: ${error.message})`)
    return null
  }
}

const { packages, errors: shapeErrors } = loadPackages({ coursesDir, only })
const knownSlugs = new Set(listSlugs(coursesDir))
const learningValidate = await learningValidator()
let failed = shapeErrors.length > 0
for (const e of shapeErrors) console.log(`✗ ${e}`)
console.log(learningValidate ? 'Using hitl-learning validateCourseContentInput from ../hitl-learning' : 'hitl-learning not found next to this repo: server validator skipped')

const archivedSlugs = new Set(packages.filter((p) => p.course.status === 'archived').map((p) => p.slug))
const results = []
for (const pkg of packages) {
  const r = checkCourse(pkg.course, { coursesDir, knownSlugs, learningValidate })
  results.push({ slug: pkg.slug, ...r })
  if (values.json) continue
  const i = r.info
  console.log(`\n${r.errors.length ? '✗' : '✓'} ${pkg.slug}: formula ${i.minutes} min, durationMinutes ${pkg.course.durationMinutes}, ` +
    `min font ratio ${i.minFontRatio ? `1/${(1 / i.minFontRatio).toFixed(1)}` : 'n/a'}, max diagram words ${i.maxDiagramWords}, ` +
    `${i.diagrams.length} diagram(s), ${i.links.length} course link(s)`)
  for (const p of i.pages) console.log(`    ${p.slug}: ${p.words} words, ${p.images} img, ${p.cards} card, ${p.questions} q${p.videos ? `, ${p.videos} video` : ''} → ${p.formula} (est ${p.estimatedMinutes})`)
  for (const v of i.videos) console.log(`    video ${v.file} (page ${v.page}): ${v.seconds ?? '?'} s`)
  for (const l of i.links) console.log(`    link ${l.href} (page ${l.page})`)
  if (values.words) for (const d of i.diagrams) console.log(`    [${d.page}] ${d.file} ${d.viewBox} ${d.size}: ${d.words} words: ${d.text}`)
  for (const l of i.links) if (archivedSlugs.has(l.slug)) r.errors.push(`page ${l.page}: ${l.href} points at an archived course`)
  for (const e of r.errors) console.log(`  ✗ ${e}`)
  for (const w of r.warnings) console.log(`  ! ${w}`)
  if (r.errors.length) failed = true
}
// Specialisations: shape, learning's validator, cover SVG, and courses that exist here and are not archived.
const { specialisations, errors: specShape } = loadSpecialisations({ dir: values['specialisations-dir'] ? path.resolve(values['specialisations-dir']) : SPECIALISATIONS_DIR })
const learningValidateSpec = await learningValidator('specialisationValidators.js', 'validateSpecialisationInput')
const allCourses = only.length ? loadPackages({ coursesDir }).packages : packages
const activeSlugs = new Set(allCourses.filter((p) => p.course.status !== 'archived').map((p) => p.slug))
for (const e of specShape) { console.log(`✗ ${e}`); failed = true }
for (const spec of specialisations) {
  const errs = checkSpecialisation(spec, { knownCourseSlugs: activeSlugs, learningValidate: learningValidateSpec })
  results.push({ slug: `specialisation:${spec.slug}`, errors: errs, warnings: [] })
  if (!values.json) {
    console.log(`\n${errs.length ? '✗' : '✓'} specialisation ${spec.slug}: ${spec.spec.coursePublicIds.length} course(s)`)
    for (const e of errs) console.log(`  ✗ ${e}`)
  }
  if (errs.length) failed = true
}
if (values.json) console.log(JSON.stringify({ shapeErrors, results }, null, 2))
console.log(failed ? '\nChecks FAILED' : `\nAll ${packages.length} course package(s) and ${specialisations.length} specialisation(s) pass`)
process.exit(failed ? 1 : 0)
