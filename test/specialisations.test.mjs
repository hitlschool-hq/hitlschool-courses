import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { createApi } from '../scripts/lib/api.mjs'
import { memoryStateStore, runImport } from '../scripts/lib/importer.mjs'
import { loadPackages } from '../scripts/lib/packages.mjs'
import { checkSpecialisation, loadSpecialisations, validateSpecialisation } from '../scripts/lib/specialisations.mjs'
import { syncArt } from '../scripts/sync-art.mjs'
import { API, ART, DOMAINS, TOKEN, course, makeRepo, mockServer, spec } from './helpers.mjs'

const archivedCourse = (slug) => ({ ...course(slug), status: 'archived' })
const ACTIVE_DOMAINS = [
  { id: 'p', name: 'AI training', slug: 'ai-training', parentId: null, status: 'active' },
  { id: 'c', name: 'RLHF', slug: 'rlhf', parentId: 'p', status: 'active' },
  { id: 'd', name: 'SFT', slug: 'sft', parentId: 'p', status: 'active' },
]
const serverCourse = (publicId, slug, status = 'published') => ({ id: publicId, publicId, slug, title: `Server ${slug}`, status, updatedAt: '2026-12-01T00:00:00Z' })

function setup({ courses = [course('hitl-basics-a'), course('hitl-basics-b')], specs = [spec('track', ['hitl-basics-a', 'hitl-basics-b'])], server = {} } = {}) {
  const repo = makeRepo(courses, specs)
  const srv = mockServer({ domains: ACTIVE_DOMAINS, ...server })
  const store = memoryStateStore()
  const run = (extra = {}) => {
    const { packages, errors } = loadPackages({ coursesDir: repo.coursesDir })
    assert.deepEqual(errors, [])
    const loaded = loadSpecialisations({ dir: repo.specialisationsDir })
    assert.deepEqual(loaded.errors, [])
    const api = createApi({ base: API, token: TOKEN, fetchImpl: srv.fetch })
    return runImport({ packages, coursesDir: repo.coursesDir, artOrigin: ART, api, domains: DOMAINS, state: store, fetchImpl: srv.fetch, log: () => {}, specialisations: loaded.specialisations, ...extra })
  }
  return { repo, srv, run }
}

describe('specialisations', () => {
  it('creates and publishes the specialisation with its courses in order; a second run changes nothing', async () => {
    const { srv, run } = setup()
    const report = await run()
    assert.deepEqual(report.errors, [])
    assert.deepEqual(report.specialisations.map((s) => s.action), ['created'])
    const [sp] = srv.specialisations
    assert.equal(sp.status, 'published')
    const ids = ['hitl-basics-a', 'hitl-basics-b'].map((slug) => srv.courses.find((c) => c.slug === slug).publicId)
    assert.deepEqual(sp.courseIds, ids)
    assert.match(sp.thumbnailUrl, /^http:\/\/web\.test\/course-art\/specialisations\/track\/cover\.svg\?v=[0-9a-f]{8}$/)
    assert.ok(srv.courses.every((c) => c.status === 'published'), 'each course stays published on its own')
    const writes = srv.writes
    const again = await run()
    assert.deepEqual(again.specialisations.map((s) => s.action), ['unchanged'])
    assert.equal(srv.writes, writes)
  })

  it('updates (PUT then publish) when the file changes, and re-publishes an archived copy', async () => {
    const { srv, run, repo } = setup()
    await run()
    const file = path.join(repo.specialisationsDir, 'track', 'specialisation.json')
    writeFileSync(file, JSON.stringify(spec('track', ['hitl-basics-b', 'hitl-basics-a'], { summary: 'New words.' })))
    const report = await run()
    assert.equal(report.specialisations[0].action, 'updated')
    assert.deepEqual(report.specialisations[0].changed, ['summary', 'coursePublicIds'])
    assert.equal(srv.specialisations[0].summary, 'New words.')
    srv.specialisations[0].status = 'archived'
    assert.equal((await run()).specialisations[0].action, 'published')
    assert.equal(srv.specialisations[0].status, 'published')
  })

  it('dry run writes nothing', async () => {
    const { srv, run } = setup()
    const report = await run({ dryRun: true })
    assert.equal(srv.writes, 0)
    assert.deepEqual(report.specialisations.map((s) => s.action), ['would be created'])
  })

  it('HEAD-checks the cover with the course art before writing anything', async () => {
    const { srv, run } = setup({ server: { art: { '/course-art/specialisations/track/cover.svg': { status: 404, type: 'text/html' } } } })
    await assert.rejects(run(), (e) => e.details.some((d) => d.includes('specialisations/track/cover.svg')))
    assert.equal(srv.writes, 0)
  })

  it('refuses Manager edits since the last import unless --force', async () => {
    const { srv, run } = setup()
    await run()
    Object.assign(srv.specialisations[0], { name: 'Edited in Manager', updatedAt: '2027-01-01T00:00:00Z' })
    const report = await run()
    assert.match(report.errors.join('\n'), /changed in the Manager.*--force/)
    const forced = await run({ force: true })
    assert.deepEqual(forced.errors, [])
    assert.equal(srv.specialisations[0].name, 'Track track')
  })
})

describe('archived course packages ("status": "archived")', () => {
  it('archives the live server copy and never publishes it, even with --force', async () => {
    const { srv, run } = setup({
      courses: [course('hitl-basics-a'), archivedCourse('old-course')],
      specs: [],
      server: { courses: [serverCourse('crs_old', 'old-course')] },
    })
    const report = await run({ force: true })
    assert.deepEqual(report.errors, [])
    assert.equal(report.courses.find((c) => c.slug === 'old-course').action, 'archived (archived in this repo)')
    assert.equal(srv.courses.find((c) => c.slug === 'old-course').status, 'archived')
    assert.ok(!srv.calls.some((c) => c.url.endsWith('/courses/crs_old/publish')), 'never published')
    const again = await run({ force: true })
    assert.equal(again.courses.find((c) => c.slug === 'old-course').action, 'archived (unchanged)')
    assert.ok(!srv.calls.some((c) => c.url.endsWith('/courses/crs_old/publish')))
  })

  it('is not created when it is missing on the server', async () => {
    const { srv, run } = setup({ courses: [archivedCourse('old-course')], specs: [] })
    const report = await run()
    assert.match(report.courses[0].action, /not on the server/)
    assert.equal(srv.courses.length, 0)
  })

  it('dry run plans the archive and writes nothing (listed once, also with --archive-others)', async () => {
    const { srv, run } = setup({ courses: [archivedCourse('old-course')], specs: [], server: { courses: [serverCourse('crs_old', 'old-course')] } })
    const report = await run({ dryRun: true, archiveOthers: true })
    assert.equal(report.courses[0].action, 'would be archived (archived in this repo)')
    assert.deepEqual(report.archived, [])
    assert.equal(srv.writes, 0)
  })

  it('links to an archived course are removed (text kept)', async () => {
    const a = course('hitl-basics-a', { links: [{ text: 'Old course', href: 'hitl-course:old-course' }] })
    const { srv, run } = setup({ courses: [a, archivedCourse('old-course')], specs: [], server: { courses: [serverCourse('crs_old', 'old-course')] } })
    const report = await run()
    assert.deepEqual(report.courses.find((c) => c.slug === 'hitl-basics-a').unresolved, ['hitl-course:old-course'])
    assert.ok(!JSON.stringify(srv.courses.find((c) => c.slug === 'hitl-basics-a').body).includes('crs_old'))
  })
})

describe('--archive-others', () => {
  const others = { courses: [serverCourse('crs_demo', 'demo-course'), serverCourse('crs_draft', 'draft-course', 'draft'), serverCourse('crs_done', 'already', 'archived')],
    specialisations: [{ id: 'spec_demo', publicId: 'spec_demo', slug: 'demo-track', name: 'Demo track', status: 'published', courseIds: ['crs_demo'], updatedAt: '2026-12-01T00:00:00Z' }] }

  it('dry run lists every other published course and specialisation and writes nothing', async () => {
    const { srv, run } = setup({ server: structuredClone(others) })
    const report = await run({ dryRun: true, archiveOthers: true })
    assert.deepEqual(report.archived.map((a) => [a.kind, a.slug, a.action]), [
      ['course', 'demo-course', 'would be archived'],
      ['specialisation', 'demo-track', 'would be archived'],
    ])
    assert.equal(srv.writes, 0)
  })

  it('archives them (never deletes), keeps this repo\'s courses and specialisation, leaves drafts alone', async () => {
    const { srv, run } = setup({ server: structuredClone(others) })
    const report = await run({ archiveOthers: true })
    assert.deepEqual(report.errors, [])
    const status = (slug) => srv.courses.find((c) => c.slug === slug).status
    assert.equal(status('demo-course'), 'archived')
    assert.equal(status('draft-course'), 'draft')
    assert.equal(status('hitl-basics-a'), 'published')
    assert.equal(srv.specialisations.find((s) => s.slug === 'demo-track').status, 'archived')
    assert.equal(srv.specialisations.find((s) => s.slug === 'track').status, 'published')
    assert.ok(!srv.calls.some((c) => c.method === 'DELETE'))
    assert.ok(report.warnings.some((w) => w.includes('1 draft course')))
  })

  it('keeps courses outside --only (keepCourses) and archives nothing while the import has errors', async () => {
    const { srv, run } = setup({ server: structuredClone(others) })
    const keep = await run({ archiveOthers: true, keepCourses: new Set(['hitl-basics-a', 'hitl-basics-b', 'demo-course']) })
    assert.equal(srv.courses.find((c) => c.slug === 'demo-course').status, 'published')
    assert.ok(!keep.archived.some((a) => a.slug === 'demo-course'))

    const broken = setup({ server: { ...structuredClone(others), failWith: { status: 400, body: { error: 'x', code: 'validation_failed', errors: ['bad'] } } } })
    const report = await broken.run({ archiveOthers: true })
    assert.ok(report.errors.some((e) => e.includes('--archive-others skipped')))
    assert.equal(broken.srv.courses.find((c) => c.slug === 'demo-course').status, 'published')
  })
})

describe('specialisation checks and art', () => {
  it('flags unknown fields, bad course ids, archived or missing courses and a photo cover', () => {
    assert.ok(validateSpecialisation({ ...spec('t', ['a']), status: 'published' }).some((e) => e.includes('unknown field "status"')))
    assert.ok(validateSpecialisation(spec('t', [])).some((e) => e.includes('at least one course')))
    assert.ok(validateSpecialisation({ ...spec('t', ['a']), coursePublicIds: ['crs_123'] }).some((e) => e.includes('hitl-course:<course slug>')))
    const { specialisationsDir } = makeRepo([], [spec('t', ['hitl-basics-a', 'old-course'])])
    const [pkg] = loadSpecialisations({ dir: specialisationsDir }).specialisations
    const errors = checkSpecialisation(pkg, { knownCourseSlugs: new Set(['hitl-basics-a']) })
    assert.deepEqual(errors, ['course old-course is not in courses/ (archived courses cannot be part of a specialisation)'])
    const photo = { ...pkg, spec: { ...pkg.spec, thumbnailUrl: 'https://hitlschool.ai/course-art/specialisations/t/cover.jpg' } }
    assert.ok(checkSpecialisation(photo, { knownCourseSlugs: new Set(['hitl-basics-a', 'old-course']) }).some((e) => e.includes('original SVG')))
  })

  it('sync-art copies the cover to public/course-art/specialisations/<slug>/', () => {
    const { coursesDir, specialisationsDir } = makeRepo([course('hitl-basics-a')], [spec('track', ['hitl-basics-a'])])
    const web = mkdtempSync(path.join(tmpdir(), 'web-'))
    syncArt({ coursesDir, specialisationsDir, webDir: web, log: () => {} })
    const out = path.join(web, 'public', 'course-art', 'specialisations', 'track', 'cover.svg')
    assert.ok(existsSync(out))
    assert.equal(readFileSync(out, 'utf8'), readFileSync(path.join(specialisationsDir, 'track', 'assets', 'cover.svg'), 'utf8'))
    assert.deepEqual(syncArt({ coursesDir, specialisationsDir, webDir: web, check: true, log: () => {} }), [])
  })

  it('the repository\'s AI Trainer specialisation holds the five basics courses in order, all active', () => {
    const { specialisations, errors } = loadSpecialisations()
    assert.deepEqual(errors, [])
    const ai = specialisations.find((s) => s.slug === 'ai-trainer')
    assert.equal(ai.spec.name, 'AI Trainer')
    assert.deepEqual(ai.spec.coursePublicIds, ['rlhf', 'sft', 'rl-environments', 'physical-ai', 'audio-ai'].map((s) => `hitl-course:hitl-basics-${s}`))
    const { packages } = loadPackages()
    const active = new Set(packages.filter((p) => p.course.status !== 'archived').map((p) => p.slug))
    assert.deepEqual(checkSpecialisation(ai, { knownCourseSlugs: active }), [])
    assert.equal(packages.find((p) => p.slug === 'rlhf-fundamentals').course.status, 'archived')
  })
})
