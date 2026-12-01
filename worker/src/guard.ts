// A net against pasting a secret by accident, not a security boundary: encoded or unknown formats pass.
const PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bcf[a-z]{1,3}_[A-Za-z0-9_-]{30,}/,
  /\bre_[A-Za-z0-9_]{24,}/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  /\b[sr]k_(live|test)_[A-Za-z0-9]{16,}/,
  /\bwhsec_[A-Za-z0-9+/=]{20,}/,
  /\bbrain_[A-Za-z0-9_-]{40,}/,
  /\bAKIA[A-Z0-9]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export const looksSecret = (text: string): boolean => PATTERNS.some((p) => p.test(text));
