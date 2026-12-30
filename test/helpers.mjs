// Test helpers: temporary course packages and an in-memory mock of learning's Manager API + the web art host.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export const TOKEN = 'test-token-SHOULD-NEVER-BE-LOGGED'
export const API = 'http://gw.test/admin-api/learning'
export const ART = 'http://web.test'

export const svg = ({ w = 960, h = 540, font = 40, text = 'Prompt Compare Model' } = {}) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><title>Diagram</title>` +
  `<text x="10" y="60" font-size="${font}" font-family="system-ui,sans-serif">${text}</text></svg>`

const p = (text, marks) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] })

export function course(slug, { links = [], extraText = 'Intro text.' } = {}) {
  return {
    title: `Course ${slug}`,
    slug,
    subtitle: 'A short subtitle',
    description: 'A description long enough to pass the schema.',
    objectives: ['Learn one thing'],
    domain: 'ai-training',
    specialization: 'rlhf',
    level: 'beginner',
    durationMinutes: 1,
    thumbnailUrl: `https://hitlschool.ai/course-art/${slug}/cover.svg`,
    authorName: 'HITL School',
    authorTitle: 'Curriculum team',
    authorBio: 'Bio.',
    status: 'published',
    chapters: [{
      title: 'Chapter one',
      summary: '',
      sortOrder: 1,
      pages: [
        {
          title: 'Lesson one',
          slug: 'lesson-one',
          summary: '',
          sortOrder: 1,
          estimatedMinutes: 1,
          kind: 'lesson',
          content: {
            type: 'doc',
            content: [
              p(extraText),
              { type: 'image', attrs: { src: `https://hitlschool.ai/course-art/${slug}/d1.svg`, alt: 'A diagram', size: 'full' } },
              ...links.map((l) => p(l.text, [{ type: 'link', attrs: { href: l.href, ...(l.drop ? { dropIfMissing: true } : {}) } }])),
            ],
          },
        },
        materialsPage(),
      ],
    }],
  }
}

/** The final "Learning materials" page every basics course ends with (the only page with outbound links). */
export function materialsPage({ links = 5, alsoLike = null } = {}) {
  const items = Array.from({ length: links }, (_, i) => ({ type: 'listItem', content: [p(`Reading ${i + 1}`, [{ type: 'link', attrs: { href: `https://example.org/r${i + 1}` } }])] }))
  return {
    title: 'Learning materials',
    slug: 'learning-materials',
    summary: '',
    sortOrder: 2,
    estimatedMinutes: 0,
    kind: 'lesson',
    content: { type: 'doc', content: [p('Further reading.'), { type: 'bulletList', content: items }, ...(alsoLike ? [p(alsoLike.text, [{ type: 'link', attrs: { href: alsoLike.href } }])] : [])] },
  }
}

/** A specialisation.json over some course slugs. */
export function spec(slug, courseSlugs, extra = {}) {
  return {
    slug,
    name: `Track ${slug}`,
    summary: 'A short plain summary.',
    domain: 'ai-training',
    level: 'beginner',
    format: 'Text',
    thumbnailUrl: `https://hitlschool.ai/course-art/specialisations/${slug}/cover.svg`,
    certificateLabel: 'Track certificate',
    objectives: ['Learn the basics'],
    companies: [],
    coursePublicIds: courseSlugs.map((s) => `hitl-course:${s}`),
    ...extra,
  }
}

export function makeRepo(courses, specs = []) {
  const root = mkdtempSync(path.join(tmpdir(), 'hitl-courses-'))
  const coursesDir = path.join(root, 'courses')
  const specialisationsDir = path.join(root, 'specialisations')
  for (const sp of specs) {
    mkdirSync(path.join(specialisationsDir, sp.slug, 'assets'), { recursive: true })
    writeFileSync(path.join(specialisationsDir, sp.slug, 'specialisation.json'), JSON.stringify(sp, null, 2))
    writeFileSync(path.join(specialisationsDir, sp.slug, 'assets', 'cover.svg'), svg({ w: 1400, h: 788, font: 60, text: 'Track' }))
  }
  for (const c of courses) {
    const dir = path.join(coursesDir, c.slug)
    mkdirSync(path.join(dir, 'assets'), { recursive: true })
    writeFileSync(path.join(dir, 'course.json'), JSON.stringify(c, null, 2))
    writeFileSync(path.join(dir, 'assets', 'cover.svg'), svg({ w: 1400, h: 788, font: 60, text: 'HITL' }))
    writeFileSync(path.join(dir, 'assets', 'd1.svg'), svg())
    writeFileSync(path.join(dir, 'CREDITS.md'), '# Credits\n')
  }
  return { root, coursesDir, specialisationsDir }
}

export const DOMAINS = {
  parent: { name: 'AI training', slug: 'ai-training' },
  children: [{ name: 'RLHF', slug: 'rlhf' }, { name: 'SFT', slug: 'sft' }],
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/**
 * In-memory learning admin API + art host. `server.writes` counts API writes; `server.calls` logs every request
 * (method, url, authorization present). Options let a test break things.
 */
export function mockServer({ domains = [], courses = [], specialisations = [], art = {}, failWith = null } = {}) {
  const server = { domains: structuredClone(domains), courses: structuredClone(courses), specialisations: structuredClone(specialisations), writes: 0, calls: [], seq: 0, clock: Date.parse('2026-12-30T10:00:00Z') }
  const now = () => new Date((server.clock += 60_000)).toISOString()
  server.touch = (slug) => { const c = server.courses.find((x) => x.slug === slug); c.updatedAt = now() }

  server.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const u = new URL(url)
    server.calls.push({ method, url: String(url), auth: Boolean(init.headers?.authorization) })
    if (u.origin === ART) {
      const file = u.pathname
      const rule = art[file] ?? (file.endsWith('.svg') ? { status: 200, type: 'image/svg+xml' } : { status: 200, type: 'image/jpeg' })
      return new Response(null, { status: rule.status, headers: { 'content-type': rule.type } })
    }
    if (!String(url).startsWith(API)) return json(404, { error: 'unknown host' })
    if (init.headers?.authorization !== `Bearer ${TOKEN}`) return json(401, { error: 'Sign in', code: 'unauthorized' })
    const route = u.pathname.slice(new URL(API).pathname.length)
    const body = init.body ? JSON.parse(init.body) : undefined
    if (method !== 'GET') {
      if (failWith) return json(failWith.status, failWith.body)
      server.writes += 1
    }
    const page = Number(u.searchParams.get('page') || 1)
    const limit = Number(u.searchParams.get('limit') || 5)
    const paged = (rows) => ({ rows: rows.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: rows.length, hasMore: page * limit < rows.length } })

    if (method === 'GET' && route === '/domains') { const r = paged(server.domains); return json(200, { domains: r.rows, parents: [], pagination: r.pagination }) }
    if (method === 'POST' && route === '/domains') {
      const d = { id: `dom-${++server.seq}`, name: body.name, slug: body.slug, parentId: body.parentId ?? null, status: 'active' }
      server.domains.push(d)
      return json(201, { domain: d })
    }
    if (method === 'GET' && route === '/courses') { const r = paged(server.courses.map(({ body: _b, ...row }) => row)); return json(200, { courses: r.rows, pagination: r.pagination }) }
    const domainOk = (b) => {
      const parent = server.domains.find((d) => d.slug === b.domain && !d.parentId && d.status === 'active')
      return parent && server.domains.some((d) => d.parentId === parent.id && d.slug === b.specialization && d.status === 'active')
    }
    if (method === 'POST' && route === '/courses/content') {
      if (!domainOk(body)) return json(400, { error: 'Choose an active specialization for the selected domain.', code: 'bad_request' })
      if (server.courses.some((c) => c.slug === body.slug)) return json(409, { error: 'slug taken', code: 'conflict' })
      const c = { id: `crs_${++server.seq}`, publicId: `crs_${server.seq}`, slug: body.slug, title: body.title, status: body.status, updatedAt: now(), body }
      server.courses.push(c)
      return json(201, { course: { ...c, body: undefined } })
    }
    const m = route.match(/^\/courses\/([^/]+)\/publish$/)
    if (method === 'POST' && m) {
      const c = server.courses.find((x) => x.publicId === decodeURIComponent(m[1]))
      if (!c) return json(404, { error: 'Course not found', code: 'not_found' })
      if (!domainOk(body)) return json(400, { error: 'Choose an active specialization for the selected domain.', code: 'bad_request' })
      Object.assign(c, { title: body.title, slug: body.slug, status: 'published', updatedAt: now(), body })
      return json(200, { course: { ...c, body: undefined } })
    }
    const archive = route.match(/^\/courses\/([^/]+)\/archive$/)
    if (method === 'POST' && archive) {
      const c = server.courses.find((x) => x.publicId === decodeURIComponent(archive[1]))
      if (!c) return json(404, { error: 'Course not found', code: 'not_found' })
      Object.assign(c, { status: 'archived', updatedAt: now() })
      return json(200, { course: { ...c, body: undefined } })
    }

    // Specialisations (shape of learning's mapTrack: courseIds in track order).
    if (method === 'GET' && route === '/specialisations') { const r = paged(server.specialisations); return json(200, { specialisations: r.rows, pagination: r.pagination }) }
    const known = (ids) => ids.every((id) => server.courses.some((c) => c.publicId === id))
    const fields = (b) => ({ name: b.name, summary: b.summary, domain: b.domain, level: b.level, format: b.format, thumbnailUrl: b.thumbnailUrl, certificateLabel: b.certificateLabel, objectives: b.objectives, companies: b.companies, courseIds: b.coursePublicIds })
    if (method === 'POST' && route === '/specialisations') {
      if (!known(body.coursePublicIds)) return json(400, { error: 'Unknown course ids', code: 'bad_request' })
      if (server.specialisations.some((x) => x.slug === body.slug)) return json(409, { error: 'A specialisation with this slug already exists', code: 'conflict' })
      const sp = { id: `spec_${++server.seq}`, publicId: `spec_${server.seq}`, slug: body.slug, status: 'draft', updatedAt: now(), ...fields(body) }
      server.specialisations.push(sp)
      return json(201, { specialisation: sp })
    }
    const sm = route.match(/^\/specialisations\/([^/]+)(?:\/(publish|archive))?$/)
    if (sm && method !== 'GET') {
      const sp = server.specialisations.find((x) => x.publicId === decodeURIComponent(sm[1]))
      if (!sp) return json(404, { error: 'Specialisation not found', code: 'not_found' })
      if (method === 'PUT' && !sm[2]) {
        if (!known(body.coursePublicIds)) return json(400, { error: 'Unknown course ids', code: 'bad_request' })
        Object.assign(sp, fields(body), { updatedAt: now() })
      } else if (method === 'POST' && sm[2] === 'publish') {
        const unpublished = sp.courseIds.filter((id) => server.courses.find((c) => c.publicId === id)?.status !== 'published')
        if (unpublished.length) return json(400, { error: `Courses must be published: ${unpublished.join(', ')}`, code: 'bad_request' })
        Object.assign(sp, { status: 'published', updatedAt: now() })
      } else if (method === 'POST' && sm[2] === 'archive') Object.assign(sp, { status: 'archived', updatedAt: now() })
      else return json(404, { error: `no route ${method} ${route}` })
      return json(200, { specialisation: sp })
    }
    return json(404, { error: `no route ${method} ${route}` })
  }
  return server
}
