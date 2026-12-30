import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { checkCourse, inspectSvg, jpegSize, standAloneRules } from '../scripts/lib/checks.mjs'
import { artRef, parseCourseLink } from '../scripts/lib/content.mjs'
import { validate } from '../scripts/lib/schema.mjs'
import { syncArt } from '../scripts/sync-art.mjs'
import { course, makeRepo, materialsPage, svg } from './helpers.mjs'

describe('schema', () => {
  it('accepts a complete course', () => {
    assert.deepEqual(validate(course('hitl-basics-a')), [])
  })
  it('rejects a rating, a bad slug, an unknown node and a missing field', () => {
    const c = course('hitl-basics-a')
    c.rating = 4.8
    c.chapters[0].pages[0].slug = 'Bad Slug'
    c.chapters[0].pages[0].content.content.push({ type: 'iframe' })
    delete c.description
    const errors = validate(c)
    assert.ok(errors.some((e) => e.includes('unexpected property "rating"')))
    assert.ok(errors.some((e) => e.includes('.slug: does not match')))
    assert.ok(errors.some((e) => e.includes('.type: must be one of')))
    assert.ok(errors.some((e) => e.includes('missing "description"')))
  })
})

describe('art references', () => {
  it('maps production and package-relative URLs to assets/', () => {
    assert.deepEqual(artRef('https://hitlschool.ai/course-art/a/d1.svg', 'x'), { slug: 'a', file: 'd1.svg' })
    assert.deepEqual(artRef('assets/d1.svg', 'x'), { slug: 'x', file: 'd1.svg' })
    assert.equal(artRef('https://upload.wikimedia.org/x.jpg', 'x'), null)
  })
  it('rejects traversal and non-image files', () => {
    assert.ok(artRef('https://hitlschool.ai/course-art/a/../b.svg', 'x').error)
    assert.ok(artRef('assets/%2e%2e/b.svg', 'x').error)
    assert.ok(artRef('assets/notes.md', 'x').error)
  })
  it('parses course links', () => {
    assert.deepEqual(parseCourseLink('hitl-course:hitl-basics-sft'), { slug: 'hitl-basics-sft', pageSlug: null })
    assert.deepEqual(parseCourseLink('hitl-course:hitl-basics-sft/what-is-sft'), { slug: 'hitl-basics-sft', pageSlug: 'what-is-sft' })
    assert.deepEqual(parseCourseLink('hitl-course:Bad'), { invalid: true })
    assert.equal(parseCourseLink('https://x.test'), null)
  })
})

describe('svg rules', () => {
  it('measures font ratio, words and orientation', () => {
    const s = inspectSvg(svg({ w: 720, h: 960, font: 28, text: 'one two three' }))
    assert.equal(s.portrait, true)
    assert.equal(s.words, 3)
    assert.ok(s.fontRatio >= 1 / 26)
    assert.deepEqual(s.problems, [])
  })
  it('flags scripts, handlers, external hrefs and missing titles', () => {
    const bad = '<svg viewBox="0 0 10 10" onload="x()"><script>1</script><image href="https://evil.test/a.png"/><text font-size="1">a</text></svg>'
    const s = inspectSvg(bad)
    for (const p of ['no <title>', 'contains <script>', 'contains an on* event attribute', 'external href https://evil.test/a.png']) assert.ok(s.problems.includes(p), p)
  })
  it('allows internal references', () => {
    const s = inspectSvg('<svg viewBox="0 0 960 540"><title>t</title><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/><rect fill="url(\'#g\')"/></svg>')
    assert.deepEqual(s.problems, [])
  })
  it('reads JPEG dimensions', () => {
    // Minimal SOF0 header: FFD8, FFC0 len=17, precision 8, height 300, width 990.
    const buf = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x03, 0xde, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    assert.deepEqual(jpegSize(buf), { height: 300, width: 990 })
  })
})

describe('course checks', () => {
  it('passes a well-formed basics course', () => {
    const c = course('hitl-basics-a')
    const { coursesDir } = makeRepo([c])
    const r = checkCourse(c, { coursesDir, knownSlugs: new Set(['hitl-basics-a']) })
    assert.deepEqual(r.errors, [])
  })
  it('requires size "macro" for portrait diagrams and small text is an error', () => {
    const c = course('hitl-basics-a')
    const { coursesDir } = makeRepo([c])
    writeFileSync(path.join(coursesDir, 'hitl-basics-a', 'assets', 'd1.svg'), svg({ w: 720, h: 960, font: 20 }))
    const r = checkCourse(c, { coursesDir })
    assert.ok(r.errors.some((e) => e.includes('must use size "macro"')))
    assert.ok(r.errors.some((e) => e.includes('below viewBox width/26')))
  })
  it('flags long code lines, unlabeled callouts, bad links, quiz shape and over-long courses', () => {
    const c = course('hitl-basics-a')
    const doc = c.chapters[0].pages[0].content.content
    doc.push({ type: 'codeBlock', content: [{ type: 'text', text: 'x'.repeat(70) }] })
    doc.push({ type: 'callout', attrs: { kind: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'no label here' }] }] })
    doc.push({ type: 'paragraph', content: [{ type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'http://x.test' } }] }] })
    c.chapters[0].pages.push({ title: 'Quiz', slug: 'quiz', estimatedMinutes: 1, kind: 'quiz', passPercent: 50, content: { type: 'doc', content: [{ type: 'quiz', attrs: { id: 'q1', question: 'Q?', kind: 'single', options: [{ id: 'a', text: 'A', correct: true }, { id: 'b', text: 'B', correct: false }] } }] } })
    c.durationMinutes = 20
    const { coursesDir } = makeRepo([c])
    const r = checkCourse(c, { coursesDir })
    for (const needle of ['code line over 62', 'callout should start with its label', 'link must be https://', 'quiz has 1 questions', 'passPercent must be 60', 'has 2 options', 'durationMinutes 20 is over 15']) {
      assert.ok(r.errors.some((e) => e.includes(needle)), needle)
    }
  })
})

describe('stand-alone course rules', () => {
  const para = (text, href) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(href ? { marks: [{ type: 'link', attrs: { href } }] } : {}) }] })
  it('passes the fixture and flags numbered titles in any course', () => {
    assert.deepEqual(standAloneRules(course('hitl-basics-a')), [])
    const c = course('rlhf-fundamentals')
    c.chapters[0].title = '1. What RLHF is'
    c.chapters[0].pages[0].title = '2) Second'
    const errors = standAloneRules(c)
    assert.ok(errors.some((e) => e.includes('chapter title starts with a number')))
    assert.ok(errors.some((e) => e.includes('page title starts with a number')))
  })
  it('flags photos, series wording, Sources lists and links inside lessons', () => {
    const c = course('hitl-basics-a')
    c.thumbnailUrl = 'https://hitlschool.ai/course-art/hitl-basics-a/cover.jpg'
    const doc = c.chapters[0].pages[0].content.content
    doc.push({ type: 'image', attrs: { src: 'https://hitlschool.ai/course-art/hitl-basics-a/photo.jpg', alt: 'x' } })
    doc.push(para('This is the first of five short courses.'))
    doc.push(para('Sources: somewhere'))
    doc.push(para('Practice: coming soon. Hands-on tasks will appear in the Practice section.'))
    doc.push(para('a link', 'https://example.org'))
    doc.push(para('Next course', 'hitl-course:hitl-basics-b'))
    const cell = (t) => ({ type: 'tableCell', content: [para(t)] })
    doc.push({ type: 'table', content: [{ type: 'tableRow', content: [cell('a'), cell('b'), cell('c')] }] })
    const errors = standAloneRules(c)
    for (const needle of ['cover must be an original illustration', 'photos are not allowed', 'suggests a course sequence', 'no "Sources:" lists', 'no links inside lessons (https://example.org)', 'no links inside lessons (hitl-course:hitl-basics-b)', 'at most 2 columns', 'do not mention the Practice section']) {
      assert.ok(errors.some((e) => e.includes(needle)), needle)
    }
  })
  it('requires the Learning materials page last, with 5-8 links and one closing course link', () => {
    const c = course('hitl-basics-a')
    c.chapters[0].pages.reverse()
    assert.ok(standAloneRules(c).some((e) => e.includes('last page must be')))
    const d = course('hitl-basics-a')
    d.chapters[0].pages[1] = materialsPage({ links: 3 })
    assert.ok(standAloneRules(d).some((e) => e.includes('3 links (want 5-8)')))
    const ok = course('hitl-basics-a')
    ok.chapters[0].pages[1] = materialsPage({ alsoLike: { text: 'You might also like: RLHF fundamentals.', href: 'hitl-course:rlhf-fundamentals' } })
    assert.deepEqual(standAloneRules(ok), [])
    const bad = course('hitl-basics-a')
    bad.chapters[0].pages[1] = materialsPage({ alsoLike: { text: 'Continue with RLHF fundamentals.', href: 'hitl-course:rlhf-fundamentals' } })
    assert.ok(standAloneRules(bad).some((e) => e.includes('closing "You might also like" line')))
  })
})

describe('sync-art', () => {
  it('copies images, skips others, removes stale files, and --check reports differences', () => {
    const { coursesDir } = makeRepo([course('hitl-basics-a')])
    writeFileSync(path.join(coursesDir, 'hitl-basics-a', 'assets', 'notes.txt'), 'x')
    const web = mkdtempSync(path.join(tmpdir(), 'web-'))
    const stale = path.join(web, 'public', 'course-art', 'hitl-basics-a', 'old.svg')
    mkdirSync(path.dirname(stale), { recursive: true })
    writeFileSync(stale, '<svg/>')
    assert.ok(syncArt({ coursesDir, webDir: web, check: true, log: () => {} }).length > 0)
    assert.ok(existsSync(stale), '--check changes nothing')
    syncArt({ coursesDir, webDir: web, log: () => {} })
    const out = path.join(web, 'public', 'course-art', 'hitl-basics-a')
    assert.ok(existsSync(path.join(out, 'd1.svg')) && existsSync(path.join(out, 'cover.svg')))
    assert.ok(!existsSync(path.join(out, 'notes.txt')))
    assert.ok(!existsSync(stale))
    assert.equal(readFileSync(path.join(out, 'd1.svg'), 'utf8'), readFileSync(path.join(coursesDir, 'hitl-basics-a', 'assets', 'd1.svg'), 'utf8'))
    assert.deepEqual(syncArt({ coursesDir, webDir: web, check: true, log: () => {} }), [])
  })
})
