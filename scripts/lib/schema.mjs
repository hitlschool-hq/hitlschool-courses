// A small JSON Schema validator for the subset used by schema/course.schema.json (no dependencies).
// Supported: type (incl. integer), required, properties, additionalProperties:false, items, enum, const,
// pattern, minLength, maxLength, minimum, maximum, minItems, maxItems, local $ref (#/$defs/…).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SCHEMA_PATH = fileURLToPath(new URL('../../schema/course.schema.json', import.meta.url))
let cached
export function courseSchema() {
  cached ??= JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'))
  return cached
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

function typeMatches(value, type) {
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  return typeOf(value) === type
}

/** Returns a list of "path: message" strings; empty when valid. */
export function validate(value, schema = courseSchema(), root = schema, path = '$', errors = []) {
  if (schema.$ref) {
    const name = schema.$ref.replace(/^#\/\$defs\//, '')
    const target = root.$defs?.[name]
    if (!target) throw new Error(`schema: unknown $ref ${schema.$ref}`)
    return validate(value, target, root, path, errors)
  }
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path}: must be ${JSON.stringify(schema.const)}`)
    return errors
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: must be one of ${schema.enum.join(', ')} (got ${JSON.stringify(value)})`)
    return errors
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some((t) => typeMatches(value, t))) {
      errors.push(`${path}: must be ${types.join(' or ')} (got ${typeOf(value)})`)
      return errors
    }
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: must be at least ${schema.minLength} characters`)
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: must be at most ${schema.maxLength} characters`)
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: does not match ${schema.pattern} (got ${JSON.stringify(value.slice(0, 80))})`)
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: must be >= ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: must be <= ${schema.maximum}`)
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: needs at least ${schema.minItems} item(s)`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: allows at most ${schema.maxItems} item(s)`)
    if (schema.items) value.forEach((item, i) => validate(item, schema.items, root, `${path}[${i}]`, errors))
  }
  if (typeOf(value) === 'object') {
    for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${path}: missing "${key}"`)
    const props = schema.properties ?? {}
    for (const [key, child] of Object.entries(value)) {
      if (props[key]) validate(child, props[key], root, `${path}.${key}`, errors)
      else if (schema.additionalProperties === false) errors.push(`${path}: unexpected property "${key}"`)
    }
  }
  return errors
}
