// Minimal client for learning's Manager API (/admin-api/learning). The token is held only in this closure:
// never logged, never written to disk, never put in a URL.

export class ApiError extends Error {
  constructor(status, body, method, path) {
    const errors = Array.isArray(body?.errors) ? body.errors : []
    super(`${method} ${path} → ${status}: ${errors.length ? errors.join('; ') : body?.error || 'request failed'}`)
    this.status = status
    this.code = body?.code
    this.errors = errors
    this.hint = hintFor(status, body?.code, path)
  }
}

function hintFor(status, code, path) {
  if (status === 401) return 'The staff token is missing, expired or invalid. Sign in to the Manager again and copy a fresh token (it lives for minutes).'
  if (code === 'mfa_required') return 'This token was not signed in with two-factor. Sign in to the Manager with your authenticator app, then copy a fresh token.'
  if (status === 403 && path.startsWith('/domains')) return 'Domains need a superadmin token.'
  if (status === 403) return 'This token is not allowed to do that. Use a superadmin token signed in with two-factor.'
  if (status === 404 && path.startsWith('/courses/')) return 'The course was not found. A non-superadmin token only sees its own courses; use a superadmin token.'
  return null
}

/**
 * @param {{ base: string, token: string, fetchImpl?: typeof fetch, headers?: Record<string,string>, timeoutMs?: number }} opts
 */
export function createApi({ base, token, fetchImpl = fetch, headers = {}, timeoutMs = 30000 }) {
  if (!token) throw new Error('createApi: a staff token is required')
  const root = String(base).replace(/\/$/, '')
  async function request(method, path, body) {
    const res = await fetchImpl(`${root}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    let json
    try { json = text ? JSON.parse(text) : {} } catch { json = { error: text.slice(0, 200) } }
    if (!res.ok) throw new ApiError(res.status, json, method, path)
    return json
  }
  return {
    get: (path) => request('GET', path),
    post: (path, body) => request('POST', path, body ?? {}),
    put: (path, body) => request('PUT', path, body ?? {}),
  }
}

/** Cloudflare Access service-token headers (only for runs from a laptop through admin.hitlschool.ai). */
export function accessHeaders(env = process.env) {
  const id = env.CF_ACCESS_CLIENT_ID
  const secret = env.CF_ACCESS_CLIENT_SECRET
  return id && secret ? { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } : {}
}
