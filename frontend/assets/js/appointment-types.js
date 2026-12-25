// ---------------------------------------------------------------------------
// appointment-types.js — locale-aware display for known scheduling vocabulary.
//
// The backend stores `appointment_type` as a bounded free-text string, so a
// record can carry a standard English catalogue label, a Bulgarian label from
// voice/AI scheduling or an earlier UI language, or a doctor-authored custom
// label. Known scheduling labels (catalogue entries plus legacy seeded labels
// and their Bulgarian equivalents) are normalized to one canonical key and
// rendered in the active interface language. Unknown custom text is never
// translated or rewritten — it is only passed through the existing UI
// dictionary so custom labels remain the author's text.
// ---------------------------------------------------------------------------

import { BG } from './i18n-bg.js';
import * as i18n from './i18n.js';
import { VISIT_TYPES, findVisitType } from './visit-types.js';

// Seeded/legacy scheduling labels that are not in the current 19-item form
// catalogue but still appear in stored appointments.
const EXTRA_CANONICAL_LABELS = ['Consultation', 'Chronic Disease Review'];
const CANONICAL_LABELS = [
  ...VISIT_TYPES.map((type) => type.label),
  ...EXTRA_CANONICAL_LABELS,
];
const KNOWN_LABELS = new Set(CANONICAL_LABELS);

// Common Bulgarian scheduling phrases that should resolve to the same
// canonical catalogue entry instead of appearing as mixed-language rows.
const EXTRA_ALIASES = {
  'контролна визита': 'Follow-up Visit',
  'контролно посещение': 'Follow-up Visit',
  'визитация': 'Consultation',
  'консултация': 'Consultation',
};

const LOOKUP = new Map();

for (const label of CANONICAL_LABELS) {
  LOOKUP.set(label.toLowerCase(), label);
  const translated = BG[label];
  if (typeof translated === 'string' && translated.trim()) {
    LOOKUP.set(translated.trim().toLowerCase(), label);
  }
}
for (const type of VISIT_TYPES) {
  LOOKUP.set(type.id.toLowerCase(), type.label);
}
for (const [alias, canonical] of Object.entries(EXTRA_ALIASES)) {
  LOOKUP.set(alias, canonical);
}

/** Resolve a stored appointment type to its canonical known label when possible. */
export function canonicalAppointmentType(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  const lowered = raw.toLowerCase();
  if (LOOKUP.has(lowered)) return LOOKUP.get(lowered);
  const matched = findVisitType(raw);
  if (matched) return matched.label;
  return raw;
}

/** Display a stored appointment type in the active interface language. */
export function appointmentTypeLabel(value, fallback = '') {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return fallback;
  const canonical = canonicalAppointmentType(raw);
  if (KNOWN_LABELS.has(canonical)) return i18n.t(canonical);
  // Unknown/custom labels: keep the author's text; only the shared dictionary
  // can translate an exact UI phrase, matching prior behavior.
  return i18n.t(canonical);
}
