// The import: check art is live, ensure domains, then create-or-update each course by slug and publish.
// Everything that talks to the network is injected (fetchImpl, api), so tests run against a mock.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expectedType, leftoverCourseLinks, resolveCourseLinks, rewriteArt } from './content.mjs'
import { specialisationBody, specialisationDiffers } from './specialisations.mjs'

export class ImportError extends Error {
  constructor(message, details = []) {
    super(message)
    this.details = details
  }
}

// ---------------------------------------------------------------- art HEAD check

/**
 * HEAD (falling back to GET with Range: bytes=0-0) every URL; each must be 200/206 with the content type of its file:
 * image/svg+xml for .svg, video/mp4 for .mp4, video/webm for .webm, text/vtt for .vtt, otherwise image/*.
 */
export async function checkImages(urls, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const failures = []
  await Promise.all(urls.map(async (url) => {
    const problem = await checkOne(url, fetchImpl, timeoutMs)
    if (problem) failures.push(`${url}: ${problem}`)
  }))
  return failures.sort()
}

async function checkOne(url, fetchImpl, timeoutMs) {
  let res
  try {
    res = await fetchImpl(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
    if (res.status === 405 || res.status === 501) {
      res = await fetchImpl(url, { method: 'GET', headers: { range: 'bytes=0-0' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
    }
  } catch (error) {
    return `not reachable (${error.cause?.code || error.name || error.message})`
  }
  if (res.status !== 200 && res.status !== 206) return `HTTP ${res.status}`
  const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
  const want = expectedType(new URL(url).pathname)
  if (want === 'image/*' ? !type.startsWith('image/') : type !== want) return `content-type ${type || '(none)'}, expected ${want}`
  return null
}

// ---------------------------------------------------------------- import state (.import-state/<env>.json)

export function fileStateStore(file) {
  return {
    read() {
      if (!existsSync(file)) return { courses: {} }
      try { return { courses: {}, ...JSON.parse(readFileSync(file, 'utf8')) } } catch { return { courses: {} } }
    },
    write(state) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`)
    },
  }
}

export function memoryStateStore(initial = { courses: {} }) {
  let state = structuredClone(initial)
  return { read: () => structuredClone(state), write: (next) => { state = structuredClone(next) } }
}

const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// ---------------------------------------------------------------- listing helpers

async function listAll(api, pathBase, key) {
  const out = []
  for (let page = 1; page < 200; page += 1) {
    const res = await api.get(`${pathBase}${pathBase.includes('?') ? '&' : '?'}page=${page}&limit=50`)
    out.push(...(res[key] ?? []))
    if (!res.pagination?.hasMore) break
  }
  return out
}

export const archivedDomainMessage = (slug) =>
  `domain ${slug} is archived. Delete it in Manager → Learning → Domains if no course uses it, then re-run; ` +
  'or restore it (Manager has no restore action yet; flagged to the coordinator). The importer never creates a duplicate.'

/** Make sure the parent domain and each child exist and are active. Returns the actions taken (or planned). */
export async function ensureDomains(api, config, { dryRun = false } = {}) {
  const actions = []
  const all = await listAll(api, '/domains?sortBy=name&sortOrder=asc', 'domains')
  const find = (slug, parentId) => all.find((d) => d.slug === slug && (d.parentId ?? null) === (parentId ?? null))
  const archived = []

  let parent = find(config.parent.slug, null)
  if (parent?.status === 'archived') archived.push(config.parent.slug)
  for (const child of config.children) {
    const existing = parent ? find(child.slug, parent.id) : null
    if (existing?.status === 'archived') archived.push(child.slug)
  }
  if (archived.length) throw new ImportError('Archived domains block the import', archived.map(archivedDomainMessage))

  if (!parent) {
    actions.push(`create domain ${config.parent.slug}`)
    if (!dryRun) parent = (await api.post('/domains', { name: config.parent.name, slug: config.parent.slug, parentId: null })).domain
  }
  for (const child of config.children) {
    if (parent && find(child.slug, parent.id)) continue
    actions.push(`create domain ${config.parent.slug}/${child.slug}`)
    if (!dryRun) await api.post('/domains', { name: child.name, slug: child.slug, parentId: parent.id })
  }
  return actions
}

export const listCourses = (api) => listAll(api, '/courses?sortBy=updatedAt&sortOrder=desc', 'courses')
export const listSpecialisations = (api) => listAll(api, '/specialisations', 'specialisations')

export async function indexCourses(api, { rows = null } = {}) {
  rows ??= await listCourses(api)
  const bySlug = new Map()
  for (const row of rows) if (row.slug) bySlug.set(row.slug, { publicId: row.publicId ?? row.id, updatedAt: row.updatedAt, status: row.status, title: row.title })
  return bySlug
}

/** A course.json with "status": "archived" is kept in the repo but must stay archived everywhere (never published). */
export const isArchivedPackage = (pkg) => pkg.course?.status === 'archived'

// ---------------------------------------------------------------- the import

/**
 * @param {object} o
 * @param {{slug:string, course:object}[]} o.packages
 * @param {string} o.coursesDir     repository courses/ folder (for art files)
 * @param {string} o.artOrigin      target web origin, e.g. http://127.0.0.1:4150
 * @param {object|null} o.api       createApi(...) result, or null for an offline dry run
 * @param {object} o.domains        domains.json
 * @param {object} o.state          state store ({ read, write })
 * @param {boolean} [o.dryRun]
 * @param {boolean} [o.force]          overwrite Manager edits (never re-publishes an archived package)
 * @param {{slug:string, dir:string, spec:object}[]} [o.specialisations]   specialisations/<slug>/ packages
 * @param {boolean} [o.archiveOthers]      archive every published course / specialisation this repo does not publish
 * @param {Set<string>} [o.keepCourses]    course slugs this repo publishes (default: the active o.packages)
 * @param {Set<string>} [o.keepSpecialisations]
 * @param {typeof fetch} [o.fetchImpl]   used for the art HEAD check
 * @param {(line:string)=>void} [o.log]
 */
export async function runImport(o) {
  const log = o.log ?? ((line) => console.log(line))
  const report = { domains: [], courses: [], specialisations: [], archived: [], warnings: [], errors: [] }
  const specs = o.specialisations ?? []
  const archivedPkgs = o.packages.filter(isArchivedPackage)
  const active = o.packages.filter((p) => !isArchivedPackage(p))

  // 1. Art URLs for this environment (+ ?v=hash), and the blocking HEAD check. Nothing is written before this passes.
  const prepared = []
  const artErrors = []
  for (const pkg of active) {
    const { course, urls, errors } = rewriteArt(pkg.course, { origin: o.artOrigin, coursesDir: o.coursesDir })
    artErrors.push(...errors.map((e) => `${pkg.slug}: ${e}`))
    prepared.push({ slug: pkg.slug, course, urls })
  }
  const specUrls = []
  for (const spec of specs) {
    const { error, url } = specialisationBody(spec, { artOrigin: o.artOrigin, publicIds: new Map() })
    if (error) artErrors.push(`specialisation ${spec.slug}: ${error}`)
    else specUrls.push(url)
  }
  if (artErrors.length) throw new ImportError('Course art problems (nothing was written)', artErrors)
  const allUrls = [...new Set([...prepared.flatMap((p) => p.urls), ...specUrls])]
  log(`Checking ${allUrls.length} art URL(s) (images, videos, captions) on ${o.artOrigin} …`)
  const failures = await checkImages(allUrls, { fetchImpl: o.fetchImpl })
  if (failures.length) {
    throw new ImportError(
      `Images are not live on ${o.artOrigin} (nothing was written). Deploy hitl-web with public/course-art first (npm run sync-art), then re-run.`,
      failures,
    )
  }

  if (!o.api) {
    log('Offline dry run (no token): art is live; skipping domain and course checks.')
    for (const p of prepared) report.courses.push({ slug: p.slug, action: 'unknown (offline)' })
    for (const p of archivedPkgs) report.courses.push({ slug: p.slug, action: 'kept archived (offline: not checked)' })
    for (const spec of specs) report.specialisations.push({ slug: spec.slug, action: 'unknown (offline)' })
    if (o.archiveOthers) report.warnings.push('--archive-others needs a token to list the server; nothing to plan offline')
    return report
  }

  // 2. Domains.
  report.domains = await ensureDomains(o.api, o.domains, { dryRun: o.dryRun })

  // 3. Existing courses, and the "changed in Manager since the last import" guard.
  const courseRows = await listCourses(o.api)
  const index = await indexCourses(o.api, { rows: courseRows })
  const state = o.state.read()
  const conflicts = []
  for (const p of prepared) {
    const server = index.get(p.slug)
    const last = state.courses?.[p.slug]
    if (server && last && last.publicId === server.publicId && Date.parse(server.updatedAt) > Date.parse(last.updatedAt) + 1000) {
      conflicts.push(`${p.slug} was changed on the server after the last import (${server.updatedAt} > ${last.updatedAt})`)
    }
  }
  if (conflicts.length && !o.force) {
    throw new ImportError('Courses were edited in the Manager since the last import. This repository is the source of truth: re-run with --force to overwrite those edits.', conflicts)
  }
  report.warnings.push(...conflicts.map((c) => `${c}; overwriting (--force)`))

  // Links never point at an archived course (on the server or in this repo): they are removed, text kept.
  const archivedSlugs = new Set(archivedPkgs.map((p) => p.slug))
  const publicIds = new Map([...index].filter(([slug, row]) => row.status !== 'archived' && !archivedSlugs.has(slug)).map(([slug, row]) => [slug, row.publicId]))
  const inRun = new Set(prepared.map((p) => p.slug))

  async function upsert(p, { pass }) {
    const { course, unresolved, invalid } = resolveCourseLinks(p.course, publicIds)
    if (invalid.length) throw new ImportError(`${p.slug}: malformed hitl-course links`, invalid)
    const leftovers = leftoverCourseLinks(course)
    if (leftovers.length) throw new ImportError(`${p.slug}: hitl-course links left after rewriting (not sent)`, leftovers)
    const body = { ...course, status: 'published' }
    const fingerprint = sha(body)
    const server = index.get(p.slug)
    const last = state.courses?.[p.slug]
    const waitingOnRun = unresolved.filter((href) => inRun.has(href.slice('hitl-course:'.length).split('/')[0]))
    const sameAsLast = server && last && last.publicId === server.publicId && last.sha === fingerprint && server.status === 'published' && !(Date.parse(server.updatedAt) > Date.parse(last.updatedAt) + 1000)

    let action
    if (sameAsLast && !o.force) action = 'unchanged'
    else action = server ? 'updated' : 'created'
    const entry = { slug: p.slug, action: o.dryRun ? `would be ${action}` : action, publicId: server?.publicId ?? null, unresolved: pass === 2 || !waitingOnRun.length ? unresolved : unresolved.filter((h) => !waitingOnRun.includes(h)) }
    if (action !== 'unchanged' && !o.dryRun) {
      const res = server
        ? await o.api.post(`/courses/${encodeURIComponent(server.publicId)}/publish`, body)
        : await o.api.post('/courses/content', body)
      const saved = res.course
      entry.publicId = saved.publicId ?? saved.id
      publicIds.set(p.slug, entry.publicId)
      index.set(p.slug, { publicId: entry.publicId, updatedAt: saved.updatedAt, status: saved.status, title: saved.title })
      state.courses[p.slug] = { publicId: entry.publicId, updatedAt: saved.updatedAt, sha: fingerprint }
      o.state.write(state)
    } else if (o.dryRun && !server) {
      publicIds.set(p.slug, `<new:${p.slug}>`)
    }
    return { entry, waitingOnRun }
  }

  // 4. Pass 1 (every course), then pass 2 for courses whose links point at courses created in pass 1.
  const again = []
  for (const p of prepared) {
    try {
      const { entry, waitingOnRun } = await upsert(p, { pass: 1 })
      report.courses.push(entry)
      if (waitingOnRun.length) again.push(p)
    } catch (error) {
      report.errors.push(describe(p.slug, error))
      if (error.status === 401 || error.status === 403) break // the token will not work for the rest either
    }
  }
  for (const p of again) {
    if (o.dryRun) break
    try {
      const { entry } = await upsert(p, { pass: 2 })
      const first = report.courses.find((c) => c.slug === p.slug)
      Object.assign(first, { unresolved: entry.unresolved, publicId: entry.publicId, relinked: entry.action !== 'unchanged' })
    } catch (error) {
      report.errors.push(describe(p.slug, error))
    }
  }

  // 5. Packages marked "status": "archived": archive the server copy if it is live; never publish or create them.
  for (const p of archivedPkgs) {
    const server = index.get(p.slug)
    const entry = { slug: p.slug, action: 'not on the server (archived in this repo; not created)', publicId: server?.publicId ?? null }
    report.courses.push(entry)
    if (!server) continue
    if (server.status === 'archived') { entry.action = 'archived (unchanged)'; continue }
    entry.action = o.dryRun ? 'would be archived (archived in this repo)' : 'archived (archived in this repo)'
    if (o.dryRun) continue
    try {
      await o.api.post(`/courses/${encodeURIComponent(server.publicId)}/archive`)
      server.status = 'archived'
      const row = courseRows.find((r) => (r.publicId ?? r.id) === server.publicId)
      if (row) row.status = 'archived'
    } catch (error) {
      entry.action = 'archive failed'
      report.errors.push(describe(p.slug, error))
    }
  }

  // 6. Specialisations (after the courses, whose public ids they need), then 7. --archive-others.
  if (specs.length) {
    if (report.errors.length) report.errors.push('specialisations skipped: fix the course errors above first')
    else await importSpecialisations(o, { specs, publicIds, state, report })
  }
  if (o.archiveOthers) {
    if (report.errors.length) report.errors.push('--archive-others skipped: nothing is archived while the import has errors')
    else await archiveOthers(o, { courseRows, active, archivedSlugs, report })
  }
  return report
}

async function importSpecialisations(o, { specs, publicIds, state, report }) {
  state.specialisations ??= {}
  const server = new Map((await listSpecialisations(o.api)).map((row) => [row.slug, row]))
  for (const spec of specs) {
    try {
      const { body, missing, error } = specialisationBody(spec, { artOrigin: o.artOrigin, publicIds })
      if (error) throw new ImportError(error)
      if (missing.length) throw new ImportError('courses not found on the server, or archived (a specialisation holds published courses only)', missing)
      const existing = server.get(spec.slug)
      const differs = existing ? specialisationDiffers(existing, body) : []
      const last = state.specialisations[spec.slug]
      if (existing && differs.length && last && last.publicId === existing.publicId
        && Date.parse(existing.updatedAt) > Date.parse(last.updatedAt) + 1000) {
        if (!o.force) throw new ImportError(`was changed in the Manager after the last import (${differs.join(', ')}). This repository is the source of truth: re-run with --force to overwrite.`)
        report.warnings.push(`specialisation ${spec.slug} was changed in the Manager; overwriting (--force)`)
      }
      const action = !existing ? 'created' : differs.length ? 'updated' : existing.status !== 'published' ? 'published' : 'unchanged'
      const entry = { slug: spec.slug, action: o.dryRun && action !== 'unchanged' ? `would be ${action}` : action, publicId: existing?.publicId ?? null, changed: differs }
      report.specialisations.push(entry)
      if (o.dryRun || action === 'unchanged') continue
      let id = existing?.publicId
      if (!existing) id = (await o.api.post('/specialisations', body)).specialisation.publicId
      else if (differs.length) await o.api.put(`/specialisations/${encodeURIComponent(id)}`, body)
      const saved = (await o.api.post(`/specialisations/${encodeURIComponent(id)}/publish`)).specialisation
      entry.publicId = saved.publicId ?? id
      state.specialisations[spec.slug] = { publicId: entry.publicId, updatedAt: saved.updatedAt }
      o.state.write(state)
    } catch (error) {
      report.errors.push(describe(`specialisation ${spec.slug}`, error))
      if (error.status === 401 || error.status === 403) break
    }
  }
}

/**
 * Archive (never delete) every published course and specialisation this repository does not publish, so learners
 * see only what it publishes. Drafts are left alone (learners cannot see them).
 */
async function archiveOthers(o, { courseRows, active, archivedSlugs, report }) {
  const keepCourses = o.keepCourses ?? new Set(active.map((p) => p.slug))
  const keepSpecs = o.keepSpecialisations ?? new Set((o.specialisations ?? []).map((s) => s.slug))
  const targets = [
    // Packages marked archived in this repo were handled in step 5 (listed once, also in a dry run).
    ...courseRows.filter((row) => row.status === 'published' && !keepCourses.has(row.slug) && !archivedSlugs.has(row.slug))
      .map((row) => ({ kind: 'course', slug: row.slug || '(no slug)', title: row.title ?? '', publicId: row.publicId ?? row.id, path: 'courses' })),
    ...(await listSpecialisations(o.api)).filter((row) => row.status === 'published' && !keepSpecs.has(row.slug))
      .map((row) => ({ kind: 'specialisation', slug: row.slug, title: row.name ?? '', publicId: row.publicId ?? row.id, path: 'specialisations' })),
  ]
  for (const t of targets) {
    const entry = { kind: t.kind, slug: t.slug, title: t.title, publicId: t.publicId, action: o.dryRun ? 'would be archived' : 'archived' }
    report.archived.push(entry)
    if (o.dryRun) continue
    try {
      await o.api.post(`/${t.path}/${encodeURIComponent(t.publicId)}/archive`)
    } catch (error) {
      entry.action = 'archive failed'
      report.errors.push(describe(`${t.kind} ${t.slug}`, error))
      if (error.status === 401 || error.status === 403) break
    }
  }
  if (!targets.length) report.warnings.push('--archive-others: nothing else is published')
  const drafts = courseRows.filter((row) => row.status === 'draft' && !keepCourses.has(row.slug)).length
  if (drafts) report.warnings.push(`${drafts} draft course(s) not in this repo were left as they are (learners cannot see drafts)`)
}

function describe(slug, error) {
  const lines = [`${slug}: ${error.message}`]
  for (const d of error.details ?? []) lines.push(`  - ${d}`)
  if (error.hint) lines.push(`  hint: ${error.hint}`)
  return lines.join('\n')
}

export function printReport(report, log = (l) => console.log(l)) {
  for (const d of report.domains) log(`domain: ${d}`)
  for (const c of report.courses) {
    const extra = [c.publicId ? `publicId ${c.publicId}` : '', c.relinked ? 'links refreshed' : ''].filter(Boolean).join(', ')
    log(`${c.slug}: ${c.action}${extra ? ` (${extra})` : ''}`)
    for (const u of c.unresolved ?? []) log(`  unresolved link (text kept, link removed): ${u}`)
  }
  for (const s of report.specialisations ?? []) {
    log(`specialisation ${s.slug}: ${s.action}${s.publicId ? ` (publicId ${s.publicId})` : ''}${s.changed?.length ? ` [${s.changed.join(', ')}]` : ''}`)
  }
  for (const a of report.archived ?? []) log(`${a.kind} ${a.slug}: ${a.action}${a.title ? ` ("${a.title}")` : ''}`)
  for (const w of report.warnings) log(`warning: ${w}`)
  for (const e of report.errors) log(`ERROR ${e}`)
}
