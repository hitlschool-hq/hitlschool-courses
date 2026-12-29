# hitlschool-courses

Course packages for HITL School (hitlschool.ai): each course is a `course.json` plus its images, with scripts
that check them, copy the images to the website, and import the courses into the learning service.

**This repository is the source of truth for these courses.** Edits made in the Manager are overwritten by the
next import (the importer warns first; see "Edited in the Manager?" below).

## What is here

```
courses/<slug>/course.json   the exact body of POST /admin-api/learning/courses/content (no rating)
courses/<slug>/assets/       the course's images (SVG diagrams, covers, photos)
courses/<slug>/CREDITS.md    title, author, licence and source for every photo
domains.json                 ai-training and its children (rlhf, sft, rl-environments, physical-ai, audio-ai)
schema/course.schema.json    the shape of course.json
scripts/check.mjs            offline checks (run before every import)
scripts/sync-art.mjs         copies assets/ into ../hitl-web/public/course-art/<slug>/
scripts/import.mjs           create-or-update each course by slug, then publish
```

Courses: `hitl-basics-rlhf`, `hitl-basics-sft`, `hitl-basics-rl-environments`, `hitl-basics-physical-ai`,
`hitl-basics-audio-ai` (each 15 minutes or less), and `rlhf-fundamentals` (exported from the dev seed, with the
"Practice: coming soon" wording; Practice is not promised to unlock).

Needs Node 22 or newer. No `npm install`: the scripts have no dependencies.

## Writing a course

- Images in `course.json` are written with the production address,
  `https://hitlschool.ai/course-art/<slug>/<file>`, and the file lives in `courses/<slug>/assets/<file>`.
  The importer swaps the address for the environment you import into and adds `?v=<hash>` so a changed file
  gets a new URL.
- Links to another course: a link mark with `href: "hitl-course:<slug>"` or `"hitl-course:<slug>/<page slug>"`.
  The importer turns it into that environment's `/app/courses/<id>[/<page>]`. If the course does not exist
  there, the link is removed and the text kept; with `"dropIfMissing": true` in the link's attrs the whole
  paragraph is removed instead.
- **Never rename a page `slug`.** Pages are matched by slug, which keeps learners' progress. Renaming a chapter
  title or a page title is safe.
- Do not add `rating`: public ratings come from real reviews only.

## Checking

```sh
npm run check            # or: node scripts/check.mjs --words   (shows each diagram's words)
npm test                 # the scripts' own tests (mocked API)
```

`check.mjs` validates the JSON schema, runs learning's own validator when `../hitl-learning` is checked out
next to this repo, and checks images (alt text, files present, SVG safety, smallest font at least the
viewBox width ÷ 26, at most 25 words per diagram, portrait diagrams and series maps at size `macro`, photos at
most 1600 px wide and followed by a credit line), data cards (lines of 62 characters or fewer), callouts
(start with their label), links, quizzes (5 questions, 3+ options, 60% to pass) and the reading time
(15 minutes or less; page minutes add up to the course's minutes).

## Importing on your laptop (local stack)

1. Copy the images to the website and make sure the web app is running:

   ```sh
   node scripts/sync-art.mjs --web ../hitl-web
   curl -I http://127.0.0.1:4150/course-art/hitl-basics-rlhf/cover.jpg    # expect 200, image/jpeg
   ```

2. Get a staff token: sign in to the local Manager (http://127.0.0.1:4160) as a superadmin, open the browser's
   developer tools → Network, click any request to `/admin-api/…`, and copy the value after `Bearer ` in its
   `Authorization` header. It is valid for about 10 minutes, which is plenty.

3. Run the importer. Put the token in the environment for this one command only (or leave it out and paste it
   at the hidden prompt):

   ```sh
   node scripts/import.mjs --env local --dry-run     # shows what would change, writes nothing
   node scripts/import.mjs --env local
   ```

   Defaults for `--env local`: API `http://127.0.0.1:4100/admin-api/learning`, images from
   `http://127.0.0.1:4150`. Use `--only hitl-basics-rlhf,hitl-basics-sft` to import some courses only.

   Locally, learning's dev seed refreshes `rlhf-fundamentals` every time learning restarts (same wording as
   here). The next import then reports it as "changed on the server": re-run with `--force`, or leave it out
   with `--only`.

## Importing in production

Order matters: the images must be live before the import (the importer checks every image and refuses to
import otherwise).

0. The `learning` service must be running in production (in `PROD_SERVICES`) with the `courses` feature on,
   and `https://hitlschool.ai/api/learning/catalog` must answer 200. Keep the website's Courses section switched
   off until then.
1. Deploy learning with the course-art rule (hitl-learning, `WEB_PUBLIC_URL=https://hitlschool.ai`).
2. Run `node scripts/sync-art.mjs --web ../hitl-web`, commit in hitl-web, and deploy web.
3. Check one file: `curl -I https://hitlschool.ai/course-art/hitl-basics-rlhf/cover.jpg` → 200 and an image type.
4. On the server, with a token from a **superadmin signed in with two-factor** (domain changes are
   superadmin-only, and Manager changes by a superadmin need a two-factor sign-in):

   ```sh
   node scripts/import.mjs --env prod --dry-run
   node scripts/import.mjs --env prod      # API defaults to http://127.0.0.1:37140/admin-api/learning (the gateway)
   ```

   Running it from a laptop instead goes through `admin.hitlschool.ai`, which sits behind Cloudflare Access:
   add `--api https://admin.hitlschool.ai/admin-api/learning` and set `CF_ACCESS_CLIENT_ID` and
   `CF_ACCESS_CLIENT_SECRET` (an Access service token) in the environment.
5. Switch the Courses section on.

### Keep the token safe

- **Never paste a token into a chat, a ticket, a commit or a file.** Type it at the hidden prompt or set it
  for a single command. The importer never prints, logs or stores it.
- Tokens expire in minutes. If the importer says the token is expired, sign in again and copy a fresh one.

## What the importer does

1. Checks every package (schema), rewrites image addresses for the environment, then sends `HEAD` to every
   image (falling back to a one-byte `GET`). Each must answer 200 with an image type (`image/svg+xml` for SVG).
   If any fails, it lists them and stops **before writing anything**.
2. Makes sure the domains in `domains.json` exist and are active. If one is **archived**, it stops and says
   so: delete it in Manager → Learning → Domains if no course uses it, then re-run (there is no restore button
   yet). It never creates a duplicate.
3. Lists existing courses and matches them **by slug**. New ones are created and published; existing ones are
   published again with the new content (`POST /courses/:id/publish`), which keeps learners' progress because
   pages are matched by slug.
4. Resolves `hitl-course:` links, in a second pass for links to courses created in the same run, and checks no
   `hitl-course:` link is left before sending.
5. Prints created / updated / unchanged for each course, unresolved links, and the course ids, and records
   what it imported in `.import-state/<env>.json` (git-ignored). Exit code 1 if anything failed, with the API's
   own error messages and a hint.

### Edited in the Manager?

If a course was changed on the server after the last import from this machine, the importer stops and lists
it. Copy the change into `course.json` if you want to keep it, or re-run with `--force` to overwrite it.

## Credits

Photos are from Wikimedia Commons and Better Images of AI under the licences listed in each course's
`CREDITS.md` and credited on the page where they appear. Diagrams and the SVG covers are original work for
HITL School.
