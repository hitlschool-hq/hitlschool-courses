import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { createApi } from '../scripts/lib/api.mjs'
import { ImportError, memoryStateStore, runImport } from '../scripts/lib/importer.mjs'
import { loadPackages } from '../scripts/lib/packages.mjs'
import { API, ART, DOMAINS, TOKEN, course, makeRepo, mockServer } from './helpers.mjs'

function setup({ courses = [course('hitl-basics-a'), course('hitl-basics-b')], server = {}, state } = {}) {
  const repo = makeRepo(courses)
  const srv = mockServer(server)
  const lines = []
  const store = state ?? memoryStateStore()
  const run = (extra = {}) => {
    const { packages, errors } = loadPackages({ coursesDir: repo.coursesDir })
    assert.deepEqual(errors, [])
    const api = extra.noToken ? null : createApi({ base: API, token: extra.token ?? TOKEN, fetchImpl: srv.fetch })
    return runImport({ packages, coursesDir: repo.coursesDir, artOrigin: ART, api, domains: DOMAINS, state: store, fetchImpl: srv.fetch, log: (l) => lines.push(l), ...extra })
  }
  return { repo, srv, lines, store, run }
}

const sentBody = (srv, slug) => srv.courses.find((c) => c.slug === slug).body

describe('import', () => {
  it('creates domains and courses on an empty server, rewriting art URLs with ?v=hash', async () => {
    const { srv, run, store } = setup()
    const report = await run()
    assert.deepEqual(report.errors, [])
    assert.deepEqual(report.domains, ['create domain ai-training', 'create domain ai-training/rlhf', 'create domain ai-training/sft'])
    assert.deepEqual(report.courses.map((c) => c.action), ['created', 'created'])
    const body = sentBody(srv, 'hitl-basics-a')
    assert.equal(body.status, 'published')
    assert.match(body.thumbnailUrl, /^http:\/\/web\.test\/course-art\/hitl-basics-a\/cover\.svg\?v=[0-9a-f]{8}$/)
    assert.match(body.chapters[0].pages[0].content.content[1].attrs.src, /^http:\/\/web\.test\/course-art\/hitl-basics-a\/d1\.svg\?v=[0-9a-f]{8}$/)
    assert.equal(store.read().courses['hitl-basics-a'].publicId, report.courses[0].publicId)
  })

  it('HEAD-checks every image before writing anything', async () => {
    const { srv, run } = setup({ server: { art: { '/course-art/hitl-basics-b/d1.svg': { status: 404, type: 'text/html' } } } })
    await assert.rejects(run(), (e) => e instanceof ImportError && /not live/.test(e.message) && e.details.some((d) => d.includes('hitl-basics-b/d1.svg') && d.includes('HTTP 404')))
    assert.equal(srv.writes, 0)
    assert.ok(srv.calls.every((c) => !c.url.startsWith(API)), 'no API call at all before the art is live')
  })

  it('rejects an SVG served with the wrong content type', async () => {
    const { srv, run } = setup({ server: { art: { '/course-art/hitl-basics-a/d1.svg': { status: 200, type: 'text/plain' } } } })
    await assert.rejects(run(), (e) => e.details.some((d) => d.includes('expected image/svg+xml')))
    assert.equal(srv.writes, 0)
  })

  it('reports a missing local art file and writes nothing', async () => {
    const c = course('hitl-basics-a')
    c.chapters[0].pages[0].content.content[1].attrs.src = 'https://hitlschool.ai/course-art/hitl-basics-a/missing.svg'
    const { srv, run } = setup({ courses: [c] })
    await assert.rejects(run(), (e) => e.details.some((d) => d.includes('missing file courses/hitl-basics-a/assets/missing.svg')))
    assert.equal(srv.writes, 0)
  })

  it('is idempotent: a second run changes nothing; an edit updates the same course by slug', async () => {
    const { srv, run, repo } = setup()
    const first = await run()
    const writes = srv.writes
    const second = await run()
    assert.deepEqual(second.courses.map((c) => c.action), ['unchanged', 'unchanged'])
    assert.equal(srv.writes, writes)

    const file = path.join(repo.coursesDir, 'hitl-basics-a', 'course.json')
    const edited = JSON.parse(readFileSync(file, 'utf8'))
    edited.subtitle = 'A new subtitle'
    writeFileSync(file, JSON.stringify(edited))
    const third = await run()
    assert.equal(third.courses[0].action, 'updated')
    assert.equal(third.courses[0].publicId, first.courses[0].publicId)
    const publish = srv.calls.filter((c) => c.method === 'POST' && c.url.endsWith(`/courses/${first.courses[0].publicId}/publish`))
    assert.equal(publish.length, 1, 'existing course goes through POST /courses/:id/publish (pages matched by slug server-side)')
    assert.equal(srv.courses.length, 2)
  })

  it('adopts an existing course with the same slug (e.g. seeded) instead of duplicating it', async () => {
    const { srv, run } = setup({
      courses: [course('rlhf-fundamentals')],
      server: { courses: [{ id: 'crs_old', publicId: 'crs_old', slug: 'rlhf-fundamentals', title: 'RLHF fundamentals', status: 'published', updatedAt: '2026-12-01T00:00:00Z' }] },
    })
    const report = await run()
    assert.deepEqual(report.courses.map((c) => [c.action, c.publicId]), [['updated', 'crs_old']])
    assert.equal(srv.courses.length, 1)
  })

  it('refuses to overwrite Manager edits made after the last import unless --force', async () => {
    const { srv, run } = setup()
    await run()
    srv.touch('hitl-basics-b')
    await assert.rejects(run(), (e) => /--force/.test(e.message) && e.details.some((d) => d.startsWith('hitl-basics-b')))
    const forced = await run({ force: true })
    assert.equal(forced.courses.find((c) => c.slug === 'hitl-basics-b').action, 'updated')
    assert.ok(forced.warnings.some((w) => w.includes('hitl-basics-b')))
  })

  it('resolves hitl-course links to public ids, in a second pass when the target is created later', async () => {
    const a = course('hitl-basics-a', { links: [{ text: 'Next: course B', href: 'hitl-course:hitl-basics-b/lesson-one' }] })
    const b = course('hitl-basics-b', { links: [{ text: 'Back to A', href: 'hitl-course:hitl-basics-a' }] })
    const { srv, run } = setup({ courses: [a, b] })
    const report = await run()
    assert.deepEqual(report.errors, [])
    const idA = report.courses[0].publicId
    const idB = report.courses[1].publicId
    const linkOf = (slug) => sentBody(srv, slug).chapters[0].pages[0].content.content[2].content[0]
    assert.deepEqual(linkOf('hitl-basics-a').marks, [{ type: 'link', attrs: { href: `/app/courses/${idB}/lesson-one` } }])
    assert.deepEqual(linkOf('hitl-basics-b').marks, [{ type: 'link', attrs: { href: `/app/courses/${idA}` } }])
    assert.ok(report.courses[0].relinked)
    assert.deepEqual(report.courses[0].unresolved, [])
    assert.ok(!JSON.stringify(srv.courses.map((c) => c.body)).includes('hitl-course:'))
  })

  it('unlinks a missing target (text kept) and drops a dropIfMissing paragraph', async () => {
    const a = course('hitl-basics-a', { links: [
      { text: 'See the robotics course', href: 'hitl-course:video-annotation-robotics' },
      { text: 'Optional extra', href: 'hitl-course:not-here', drop: true },
    ] })
    const { srv, run } = setup({ courses: [a] })
    const report = await run()
    const nodes = sentBody(srv, 'hitl-basics-a').chapters[0].pages[0].content.content
    assert.equal(nodes.length, 3, 'the dropIfMissing paragraph is removed')
    assert.deepEqual(nodes[2].content[0], { type: 'text', text: 'See the robotics course' })
    assert.deepEqual(report.courses[0].unresolved, ['hitl-course:video-annotation-robotics'])
  })

  it('stops on an archived domain with an actionable message and creates no duplicate', async () => {
    const { srv, run } = setup({ server: { domains: [
      { id: 'p', name: 'AI training', slug: 'ai-training', parentId: null, status: 'active' },
      { id: 'c1', name: 'SFT', slug: 'sft', parentId: 'p', status: 'archived' },
    ] } })
    await assert.rejects(run(), (e) => e.details.some((d) => d.startsWith('domain sft is archived') && d.includes('Delete it in Manager') && d.includes('no restore action yet')))
    assert.equal(srv.writes, 0)
  })

  it('dry run writes nothing and reports the plan', async () => {
    const { srv, run, store } = setup()
    const report = await run({ dryRun: true })
    assert.equal(srv.writes, 0)
    assert.deepEqual(report.courses.map((c) => c.action), ['would be created', 'would be created'])
    assert.ok(report.domains.length === 3)
    assert.deepEqual(store.read().courses, {})
  })

  it('offline dry run (no token) only checks the art', async () => {
    const { srv, run } = setup()
    const report = await run({ dryRun: true, noToken: true })
    assert.ok(srv.calls.every((c) => c.url.startsWith(ART)))
    assert.equal(report.courses[0].action, 'unknown (offline)')
  })

  it('a token without two-factor stops at the first write with a clear hint, and the token never appears in output', async () => {
    const { srv, run, lines } = setup({ server: {
      domains: [{ id: 'p', name: 'AI training', slug: 'ai-training', parentId: null, status: 'active' }, { id: 'c', name: 'RLHF', slug: 'rlhf', parentId: 'p', status: 'active' }, { id: 'd', name: 'SFT', slug: 'sft', parentId: 'p', status: 'active' }],
      failWith: { status: 403, body: { error: 'Confirm with your authenticator app to make this change', code: 'mfa_required' } },
    } })
    const report = await run()
    assert.equal(report.errors.length, 1, 'stops after the first refused write')
    assert.match(report.errors[0], /two-factor/)
    assert.ok(!JSON.stringify({ report, lines, calls: srv.calls }).includes(TOKEN))
  })

  it('a bad token gets a 401 hint', async () => {
    const { run } = setup()
    await assert.rejects(run({ token: 'wrong' }), (e) => e.status === 401 && /fresh token/.test(e.hint))
  })

  it('shows the API validation errors and carries on with the other courses', async () => {
    const active = [{ id: 'p', name: 'AI training', slug: 'ai-training', parentId: null, status: 'active' }, { id: 'c', name: 'RLHF', slug: 'rlhf', parentId: 'p', status: 'active' }, { id: 'd', name: 'SFT', slug: 'sft', parentId: 'p', status: 'active' }]
    const { run } = setup({ server: { domains: active, failWith: { status: 400, body: { error: 'x', code: 'validation_failed', errors: ['"Lesson one" needs content before publishing'] } } } })
    const report = await run()
    assert.equal(report.errors.length, 2)
    assert.match(report.errors[0], /needs content before publishing/)
  })
})
