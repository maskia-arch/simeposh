/**
 * PureSim Checkout Email Validation
 * Shared between client components and server route handlers.
 *
 * Rules:
 * - Trims leading and trailing whitespace
 * - Maximum 254 characters (RFC 5321)
 * - Exactly one '@'
 * - Non-empty local part before '@' without whitespace
 * - Domain part containing at least one '.'
 * - TLD consisting of at least 2 letters (a-z)
 * - No internal whitespace
 */

export interface EmailValidationResult {
  isValid: boolean;
  normalized: string;
  errorKey?: 'empty' | 'invalid' | 'blocked_domain';
}

/**
 * RFC 2606 / RFC 6761 reserved, non-deliverable, and synthetic test domains.
 * Blocks fake-order / spam floods using non-existent mail domains without
 * blocking real privacy email providers (e.g. proton.me, tuta.com, etc.).
 */
const BLOCKED_EXACT_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.edu',
  'example.de',
  'example.co',
  'example.io',
  'example.info',
  'test.com',
  'test.org',
  'test.net',
  'test.de',
  'invalid.com',
  'invalid.org',
  'invalid.net',
  'localhost',
  'localhost.localdomain',
  'domain.com',
  'email.com',
  'fake.com',
  'b.c',
]);

const BLOCKED_TLD_SUFFIXES = [
  '.example',
  '.test',
  '.invalid',
  '.localhost',
  '.local',
  '.internal',
  '.onion',
];

export function isBlockedEmailDomain(emailOrDomain: string): boolean {
  const raw = String(emailOrDomain || '').trim().toLowerCase();
  const domain = raw.includes('@') ? raw.split('@').pop() || '' : raw;
  if (!domain) return true;
  if (BLOCKED_EXACT_DOMAINS.has(domain)) return true;
  if (domain.startsWith('example.') || domain.includes('.example.')) return true;
  for (const suffix of BLOCKED_TLD_SUFFIXES) {
    if (domain.endsWith(suffix)) return true;
  }
  return false;
}

export function validateEmail(rawEmail: unknown): EmailValidationResult {
  if (typeof rawEmail !== 'string') {
    return { isValid: false, normalized: '', errorKey: 'empty' };
  }

  const normalized = rawEmail.trim();
  if (normalized.length === 0) {
    return { isValid: false, normalized: '', errorKey: 'empty' };
  }

  if (normalized.length > 254) {
    return { isValid: false, normalized, errorKey: 'invalid' };
  }

  // Reject internal spaces
  if (/\s/.test(normalized)) {
    return { isValid: false, normalized, errorKey: 'invalid' };
  }

  const parts = normalized.split('@');
  if (parts.length !== 2) {
    return { isValid: false, normalized, errorKey: 'invalid' };
  }

  const [local, domain] = parts;
  if (!local || local.length === 0 || !domain || domain.length === 0) {
    return { isValid: false, normalized, errorKey: 'invalid' };
  }

  // Domain cannot start or end with '.' and must have at least one '.'
  if (domain.startsWith('.') || domain.endsWith('.') || !domain.includes('.')) {
    return { isValid: false, normalized, errorKey: 'invalid' };
  }

  // Check TLD (last domain segment) has at least 2 alpha characters
  const domainParts = domain.split('.');
  const tld = domainParts[domainParts.length - 1];
  if (!tld || tld.length < 2 || !/^[a-zA-Z]+$/.test(tld)) {
    return { isValid: false, normalized, errorKey: 'invalid' };
  }

  // Standard safe email pattern check
  const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/;
  if (!emailRegex.test(normalized)) {
    return { isValid: false, normalized, errorKey: 'invalid' };
  }

  const lower = normalized.toLowerCase();

  // Reject RFC 2606 / RFC 6761 reserved & synthetic test domains
  if (isBlockedEmailDomain(lower)) {
    return { isValid: false, normalized: lower, errorKey: 'blocked_domain' };
  }

  return {
    isValid: true,
    normalized: lower,
  };
}

export function isValidEmail(email: unknown): boolean {
  return validateEmail(email).isValid;
}
