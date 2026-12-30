import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { createApi } from '../scripts/lib/api.mjs'
import { checkCourse } from '../scripts/lib/checks.mjs'
import { artRef, expectedType, rewriteArt } from '../scripts/lib/content.mjs'
import { checkImages, memoryStateStore, runImport } from '../scripts/lib/importer.mjs'
import { loadPackages } from '../scripts/lib/packages.mjs'
import { isWebm, mp4Info, parseVtt } from '../scripts/lib/video.mjs'
import { syncArt } from '../scripts/sync-art.mjs'
import { API, ART, DOMAINS, TOKEN, course, makeRepo, mockServer } from './helpers.mjs'

// A minimal MP4: ftyp + moov(mvhd, trak/mdia/minf/stbl/stsd with one sample entry of `codec`).
const box = (type, ...parts) => {
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + body.length)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}
export function fakeMp4({ seconds = 20, codec = 'avc1' } = {}) {
  const mvhd = Buffer.alloc(100)
  mvhd.writeUInt32BE(1000, 12) // timescale
  mvhd.writeUInt32BE(Math.round(seconds * 1000), 16) // duration
  const stsdBody = Buffer.alloc(8 + 16)
  stsdBody.writeUInt32BE(1, 4)
  stsdBody.writeUInt32BE(16, 8)
  stsdBody.write(codec, 12, 'latin1')
  const stsd = box('stsd', stsdBody)
  return Buffer.concat([box('ftyp', Buffer.from('isom\0\0\x02\0isomavc1', 'latin1')), box('moov', box('mvhd', mvhd), box('trak', box('mdia', box('minf', box('stbl', stsd)))))])
}
const fakeWebm = () => Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])
const VTT = 'WEBVTT\n\n00:00.000 --> 00:04.000\nThe annotator draws a box.\n\n00:04.000 --> 00:19.500\nThe box follows the cart.\n'

const video = (slug, extra = {}) => ({
  type: 'video',
  attrs: {
    src: `https://hitlschool.ai/course-art/${slug}/v1.mp4`,
    srcWebm: `https://hitlschool.ai/course-art/${slug}/v1.webm`,
    poster: `https://hitlschool.ai/course-art/${slug}/v1-poster.png`,
    captions: `https://hitlschool.ai/course-art/${slug}/v1.vtt`,
    captionsLang: 'en',
    title: 'Tracking a box',
    description: 'A box follows a cart across frames.',
    transcript: 'The annotator draws a box. The box follows the cart.',
    ...extra,
  },
})

function videoRepo({ slug = 'hitl-basics-a', node = video(slug), files = {} } = {}) {
  const c = course(slug)
  c.chapters[0].pages[0].content.content.push(node)
  c.chapters[0].pages[0].estimatedMinutes = 1
  const repo = makeRepo([c])
  const assets = path.join(repo.coursesDir, slug, 'assets')
  const all = { 'v1.mp4': fakeMp4(), 'v1.webm': fakeWebm(), 'v1-poster.png': Buffer.from('png'), 'v1.vtt': VTT, ...files }
  for (const [name, data] of Object.entries(all)) if (data !== null) writeFileSync(path.join(assets, name), data)
  return { repo, course: c }
}
const run = (r) => checkCourse(r.course, { coursesDir: r.repo.coursesDir })

describe('video files', () => {
  it('reads the codec and duration of an MP4, and spots WebM', () => {
    const info = mp4Info(fakeMp4({ seconds: 21.5 }))
    assert.ok(info.codecs.has('avc1'))
    assert.equal(info.duration, 21.5)
    assert.equal(mp4Info(Buffer.from('not a video at all')), null)
    assert.ok(isWebm(fakeWebm()))
    assert.ok(!isWebm(fakeMp4()))
  })

  it('parses WebVTT cues and rejects broken files', () => {
    const ok = parseVtt(VTT)
    assert.deepEqual(ok.errors, [])
    assert.equal(ok.cues.length, 2)
    assert.equal(ok.cues[1].end, 19.5)
    assert.ok(parseVtt('1\n00:00:01,000 --> 00:00:02,000\nSRT').errors.includes('does not start with "WEBVTT"'))
    assert.ok(parseVtt('WEBVTT\n\n00:05.000 --> 00:02.000\nBackwards').errors.some((e) => e.includes('ends before it starts')))
    assert.ok(parseVtt('WEBVTT\n\n00:01.000 --> 00:02.000\n<script>x</script>').errors.some((e) => e.includes('markup')))
    assert.ok(parseVtt('WEBVTT\n').errors.includes('has no cues'))
  })

  it('maps video, captions and poster art by kind', () => {
    assert.deepEqual(artRef('assets/v1.mp4', 'x', 'video'), { slug: 'x', file: 'v1.mp4' })
    assert.deepEqual(artRef('assets/v1.vtt', 'x', 'captions'), { slug: 'x', file: 'v1.vtt' })
    assert.ok(artRef('assets/v1.mp4', 'x').error, 'an mp4 is not an image')
    assert.ok(artRef('assets/v1.png', 'x', 'video').error, 'a png is not a video')
    assert.ok(artRef('assets/../v1.mp4', 'x', 'video').error)
    assert.equal(expectedType('/a/v1.mp4?v=1'), 'video/mp4')
    assert.equal(expectedType('/a/v1.webm'), 'video/webm')
    assert.equal(expectedType('/a/v1.vtt'), 'text/vtt')
  })
})

describe('video checks', () => {
  it('passes a complete course video and counts its running time', () => {
    const r = videoRepo()
    const result = run(r)
    assert.deepEqual(result.errors, [])
    assert.ok(!result.warnings.some((w) => /v1\./.test(w)), 'all four files count as used')
    assert.equal(result.info.videos[0].seconds, 20)
    const page = result.info.pages[0]
    assert.equal(page.videos, 1)
    assert.ok(page.formula > 20 / 60, 'video minutes are in the reading formula')
  })

  it('requires captions, a title and a transcript', () => {
    const r = videoRepo({ node: video('hitl-basics-a', { captions: '', title: '', transcript: '' }) })
    const errors = run(r).errors.join('\n')
    assert.match(errors, /without captions/)
    assert.match(errors, /without a title/)
    assert.match(errors, /without a transcript/)
  })

  it('rejects a non-H.264 MP4, a missing file, an outside URL and captions longer than the video', () => {
    const codec = run(videoRepo({ files: { 'v1.mp4': fakeMp4({ codec: 'hvc1' }) } })).errors
    assert.ok(codec.some((e) => e.includes('must be H.264')))
    const missing = run(videoRepo({ files: { 'v1.webm': null } })).errors
    assert.ok(missing.some((e) => e.includes('missing courses/hitl-basics-a/assets/v1.webm')))
    const outside = run(videoRepo({ node: video('hitl-basics-a', { src: 'https://cdn.example.com/v.mp4' }) })).errors
    assert.ok(outside.some((e) => e.includes('must be course art')))
    const long = run(videoRepo({ files: { 'v1.mp4': fakeMp4({ seconds: 10 }) } })).errors
    assert.ok(long.some((e) => e.includes('captions run to 19.5 s but the video is 10.0 s')))
  })

  it('caps the file size and keeps YouTube out of the basics courses', () => {
    const big = run(videoRepo({ files: { 'v1.mp4': Buffer.concat([fakeMp4(), Buffer.alloc(4 * 1024 * 1024)]) } })).errors
    assert.ok(big.some((e) => /MB \(max 4 MB\)/.test(e)))
    const yt = run(videoRepo({ node: { type: 'youtube', attrs: { src: 'https://youtu.be/dQw4w9WgXcQ', title: 'T', transcript: 'W' } } })).errors
    assert.ok(yt.some((e) => e.includes('original videos only')))
  })
})

describe('video import', () => {
  it('rewrites every video file URL with ?v=hash and HEAD-checks each with its own content type', async () => {
    const r = videoRepo()
    const { course: out, urls, errors } = rewriteArt(r.course, { origin: ART, coursesDir: r.repo.coursesDir })
    assert.deepEqual(errors, [])
    const attrs = out.chapters[0].pages[0].content.content.at(-1).attrs
    for (const f of ['src', 'srcWebm', 'poster', 'captions']) assert.match(attrs[f], /^http:\/\/web\.test\/course-art\/hitl-basics-a\/v1[.-][a-z0-9.-]+\?v=[0-9a-f]{8}$/)
    assert.equal(urls.length, 6)

    const served = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.vtt': 'text/vtt; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' }
    const fetchImpl = async (url) => new Response(null, { status: 200, headers: { 'content-type': served[path.extname(new URL(url).pathname)] } })
    assert.deepEqual(await checkImages(urls, { fetchImpl }), [])
    const wrong = async (url) => new Response(null, { status: 200, headers: { 'content-type': url.includes('.vtt') ? 'text/plain' : served[path.extname(new URL(url).pathname)] } })
    const failures = await checkImages(urls, { fetchImpl: wrong })
    assert.equal(failures.length, 1)
    assert.match(failures[0], /v1\.vtt.*expected text\/vtt/)
  })

  it('stops before writing when a video file is not live', async () => {
    const r = videoRepo()
    const srv = mockServer({ art: { '/course-art/hitl-basics-a/v1.mp4': { status: 404, type: 'text/html' } } })
    const { packages } = loadPackages({ coursesDir: r.repo.coursesDir })
    await assert.rejects(runImport({ packages, coursesDir: r.repo.coursesDir, artOrigin: ART, api: createApi({ base: API, token: TOKEN, fetchImpl: srv.fetch }), domains: DOMAINS, state: memoryStateStore(), fetchImpl: srv.fetch, log: () => {} }),
      (e) => e.details.some((d) => d.includes('v1.mp4') && d.includes('HTTP 404')))
    assert.equal(srv.writes, 0)
  })

  it('sync-art copies videos and captions to the web folder', () => {
    const r = videoRepo()
    const web = mkdtempSync(path.join(tmpdir(), 'hitl-web-'))
    mkdirSync(path.join(web, 'public'), { recursive: true })
    syncArt({ coursesDir: r.repo.coursesDir, specialisationsDir: r.repo.specialisationsDir, webDir: web, log: () => {} })
    for (const f of ['v1.mp4', 'v1.webm', 'v1.vtt', 'v1-poster.png']) assert.ok(existsSync(path.join(web, 'public', 'course-art', 'hitl-basics-a', f)), f)
  })
})
