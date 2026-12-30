#!/usr/bin/env node
// Copy each course's assets/ art (images, videos, captions) into hitl-web/public/course-art/<slug>/ (served as static files), and each
// specialisation's into hitl-web/public/course-art/specialisations/<slug>/.
//
//   node scripts/sync-art.mjs [--web ../hitl-web] [--only slug,slug] [--check]
//
// --check copies nothing and exits 1 if the web folder differs (use it before a release).
// Files in public/course-art/<slug>/ that are no longer in assets/ are removed (that folder is owned by this repo).
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { ART_EXTENSIONS } from './lib/content.mjs'
import { COURSES_DIR, REPO_ROOT, listSlugs } from './lib/packages.mjs'
import { ART_FOLDER, SPECIALISATIONS_DIR, listSpecialisationSlugs } from './lib/specialisations.mjs'

function files(dir, base = dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (name.startsWith('.')) return []
    if (statSync(full).isDirectory()) return files(full, base)
    return ART_EXTENSIONS.has(path.extname(name).toLowerCase()) ? [path.relative(base, full)] : []
  })
}

const same = (a, b) => existsSync(b) && readFileSync(a).equals(readFileSync(b))

export function syncArt({ coursesDir = COURSES_DIR, specialisationsDir = SPECIALISATIONS_DIR, webDir, only = [], check = false, log = console.log }) {
  const target = path.join(webDir, 'public', 'course-art')
  const changes = []
  const folders = [
    ...listSlugs(coursesDir).map((slug) => ({ label: slug, src: path.join(coursesDir, slug, 'assets'), dst: path.join(target, slug) })),
    ...listSpecialisationSlugs(specialisationsDir).map((slug) => ({ label: `${ART_FOLDER}/${slug}`, src: path.join(specialisationsDir, slug, 'assets'), dst: path.join(target, ART_FOLDER, slug) })),
  ]
  for (const { label: slug, src, dst } of folders) {
    if (only.length && !only.includes(slug)) continue
    const wanted = files(src)
    for (const rel of wanted) {
      const from = path.join(src, rel)
      const to = path.join(dst, rel)
      if (same(from, to)) continue
      changes.push(`copy ${slug}/${rel}`)
      if (!check) { mkdirSync(path.dirname(to), { recursive: true }); copyFileSync(from, to) }
    }
    for (const rel of files(dst)) {
      if (wanted.includes(rel)) continue
      changes.push(`remove ${slug}/${rel}`)
      if (!check) rmSync(path.join(dst, rel))
    }
  }
  for (const c of changes) log(`${check ? 'differs: ' : ''}${c}`)
  log(changes.length ? `${changes.length} change(s)${check ? ' needed' : ''} in ${target}` : `up to date: ${target}`)
  return changes
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { values } = parseArgs({ options: { web: { type: 'string' }, only: { type: 'string' }, check: { type: 'boolean', default: false } } })
  const webDir = path.resolve(values.web ?? path.join(REPO_ROOT, '..', 'hitl-web'))
  if (!existsSync(path.join(webDir, 'package.json'))) {
    console.error(`hitl-web not found at ${webDir}; pass --web <path to hitl-web>`)
    process.exit(2)
  }
  const changes = syncArt({ webDir, only: values.only ? values.only.split(',') : [], check: values.check })
  process.exit(values.check && changes.length ? 1 : 0)
}
