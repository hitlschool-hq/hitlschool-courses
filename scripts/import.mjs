#!/usr/bin/env node
// Import course packages into the learning service (create-or-update by slug, then publish).
//
//   HITL_STAFF_TOKEN=… node scripts/import.mjs --env local [--only a,b] [--dry-run] [--force] [--archive-others]
//   node scripts/import.mjs --env prod --api http://127.0.0.1:37140/admin-api/learning
//
// The staff token comes from HITL_STAFF_TOKEN or a hidden prompt. It is never printed, logged or stored.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline'
import { accessHeaders, createApi } from './lib/api.mjs'
import { ART_ORIGINS } from './lib/content.mjs'
import { fileStateStore, isArchivedPackage, printReport, runImport } from './lib/importer.mjs'
import { COURSES_DIR, REPO_ROOT, loadPackages } from './lib/packages.mjs'
import { SPECIALISATIONS_DIR, loadSpecialisations } from './lib/specialisations.mjs'

const API_DEFAULTS = {
  local: 'http://127.0.0.1:4100/admin-api/learning',
  // On the production server: the gateway's loopback port (HITL_HOST_PORT_BASE 37100 + gateway offset 40).
  prod: 'http://127.0.0.1:37140/admin-api/learning',
}

const USAGE = `Usage: node scripts/import.mjs [--env local|prod] [--api <url>] [--art-origin <origin>]
                               [--only slug,slug] [--dry-run] [--force] [--archive-others]
  --env         target environment (default local). Picks the defaults below and the state file.
  --api         learning admin API base (local: ${API_DEFAULTS.local}; prod: ${API_DEFAULTS.prod})
  --art-origin  web origin serving /course-art (local: ${ART_ORIGINS.local}; prod: ${ART_ORIGINS.prod})
  --only        import only these course slugs
  --dry-run     check everything and print the plan; write nothing (works without a token: art check only)
  --force       overwrite courses that were edited in the Manager since the last import
                (never re-publishes a course whose course.json says "status": "archived")
  --archive-others  archive (never delete) every published course and specialisation this repo does not
                publish. Run it with --dry-run first: it lists what it would archive.
Token: set HITL_STAFF_TOKEN in the environment (a superadmin signed in with two-factor), or type it at the prompt.`

function args() {
  const { values } = parseArgs({
    options: {
      env: { type: 'string', default: 'local' },
      api: { type: 'string' },
      'art-origin': { type: 'string' },
      only: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'archive-others': { type: 'boolean', default: false },
      'specialisations-dir': { type: 'string' },
      'courses-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  return values
}

/** Read a secret from the terminal without echoing it. */
function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s) }
    rl.question(question, (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer.trim()) })
  })
}

async function main() {
  const a = args()
  if (a.help) { console.log(USAGE); return 0 }
  if (!['local', 'prod'].includes(a.env) && !(a.api && a['art-origin'])) {
    console.error(`--env ${a.env}: give --api and --art-origin for a custom environment\n\n${USAGE}`)
    return 2
  }
  const apiBase = a.api ?? API_DEFAULTS[a.env]
  const artOrigin = (a['art-origin'] ?? ART_ORIGINS[a.env]).replace(/\/$/, '')
  const coursesDir = a['courses-dir'] ? path.resolve(a['courses-dir']) : COURSES_DIR
  const only = a.only ? a.only.split(',').map((s) => s.trim()).filter(Boolean) : []

  const { packages, errors } = loadPackages({ coursesDir, only })
  if (errors.length) {
    console.error('Course packages are invalid (nothing was written):')
    for (const e of errors) console.error(`  - ${e}`)
    console.error('Run `npm run check` for the full report.')
    return 1
  }
  if (!packages.length) { console.error('No course packages found.'); return 1 }
  const specDir = a['specialisations-dir'] ? path.resolve(a['specialisations-dir']) : SPECIALISATIONS_DIR
  const { specialisations, errors: specErrors } = loadSpecialisations({ dir: specDir })
  if (specErrors.length) {
    console.error('Specialisation packages are invalid (nothing was written):')
    for (const e of specErrors) console.error(`  - ${e}`)
    return 1
  }
  // --archive-others keeps every course this repo publishes, whatever --only says.
  const all = only.length ? loadPackages({ coursesDir }).packages : packages
  const keepCourses = new Set(all.filter((p) => !isArchivedPackage(p)).map((p) => p.slug))

  let token = process.env.HITL_STAFF_TOKEN?.trim()
  if (!token && process.stdin.isTTY && !a['dry-run']) token = await promptHidden('Staff token (hidden): ')
  if (!token && !a['dry-run']) { console.error('No staff token. Set HITL_STAFF_TOKEN or run in a terminal to be prompted.'); return 2 }
  const api = token ? createApi({ base: apiBase, token, headers: accessHeaders() }) : null

  console.log(`${a['dry-run'] ? 'DRY RUN: ' : ''}importing ${packages.map((p) => p.slug + (isArchivedPackage(p) ? ' (archived)' : '')).join(', ')}`)
  if (specialisations.length) console.log(`  specialisations ${specialisations.map((s) => s.slug).join(', ')}`)
  if (a['archive-others']) console.log('  --archive-others: published courses and specialisations not in this repo will be archived')
  console.log(`  api ${apiBase}\n  art ${artOrigin}`)
  const domains = JSON.parse(readFileSync(path.join(REPO_ROOT, 'domains.json'), 'utf8'))
  const state = fileStateStore(path.join(REPO_ROOT, '.import-state', `${a.env}.json`))

  try {
    const report = await runImport({
      packages, coursesDir, artOrigin, api, domains, state, dryRun: a['dry-run'], force: a.force,
      specialisations, archiveOthers: a['archive-others'], keepCourses,
    })
    printReport(report)
    return report.errors.length ? 1 : 0
  } catch (error) {
    console.error(`ERROR ${error.message}`)
    for (const d of error.details ?? []) console.error(`  - ${d}`)
    if (error.hint) console.error(`  hint: ${error.hint}`)
    return 1
  }
}

main().then((code) => process.exit(code), (error) => { console.error(error); process.exit(1) })
