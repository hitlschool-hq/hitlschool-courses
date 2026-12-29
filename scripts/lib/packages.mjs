// Load course packages from courses/<slug>/course.json and check their shape.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validate } from './schema.mjs'

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const COURSES_DIR = path.join(REPO_ROOT, 'courses')

export function listSlugs(coursesDir = COURSES_DIR) {
  if (!existsSync(coursesDir)) return []
  return readdirSync(coursesDir)
    .filter((name) => !name.startsWith('.') && statSync(path.join(coursesDir, name)).isDirectory())
    .filter((name) => existsSync(path.join(coursesDir, name, 'course.json')))
    .sort()
}

/** Returns { packages: [{ slug, dir, course }], errors: [string] }. */
export function loadPackages({ coursesDir = COURSES_DIR, only = [] } = {}) {
  const errors = []
  const packages = []
  const slugs = listSlugs(coursesDir)
  for (const want of only) if (!slugs.includes(want)) errors.push(`--only ${want}: no courses/${want}/course.json`)
  for (const slug of slugs) {
    if (only.length && !only.includes(slug)) continue
    const dir = path.join(coursesDir, slug)
    let course
    try {
      course = JSON.parse(readFileSync(path.join(dir, 'course.json'), 'utf8'))
    } catch (error) {
      errors.push(`${slug}: course.json is not valid JSON (${error.message})`)
      continue
    }
    const shape = validate(course)
    for (const e of shape) errors.push(`${slug}: ${e}`)
    if (course.slug !== slug) errors.push(`${slug}: course.json slug "${course.slug}" must equal its folder name`)
    if (!shape.length) packages.push({ slug, dir, course })
  }
  return { packages, errors }
}
