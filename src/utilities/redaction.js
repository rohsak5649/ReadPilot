const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_RE = /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}(?!\w)/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SENSITIVE_KEY_RE =
  /^(email|phone|mobile|token|idToken|accessToken|refreshToken|password|secret|ssn|creditCard|authorization|authToken|apiKey|uid|userId)$/i;

/**
 * Redacts PII and authentication tokens from arbitrary strings used in
 * analytics labels, logs, or diagnostics.
 */
export function redactString(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(JWT_RE, '[REDACTED_TOKEN]')
    .replace(BEARER_RE, 'Bearer [REDACTED_TOKEN]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]')
    .replace(PHONE_RE, '[REDACTED_PHONE]');
}

/**
 * Produces a safe display label for analytics and reports.
 */
export function sanitizeLabel(label) {
  if (typeof label !== 'string' || !label.trim()) {
    throw new TypeError('Expected a nonempty label');
  }
  return redactString(label.trim()).slice(0, 180);
}

/**
 * Recursively redacts sensitive field values in plain diagnostic objects.
 */
export function redactObject(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 32).map((item) => redactObject(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactObject(v, depth + 1);
    }
  }
  return out;
}

/**
 * FNV-1a 64-bit hash (returned as hex string) for compact diagnostic
 * identifiers only. Never use this for authorization or anonymization.
 */
export function stableHash(input) {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const str = String(input);
  for (let i = 0; i < str.length; i++) {
    hash ^= BigInt(str.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}
