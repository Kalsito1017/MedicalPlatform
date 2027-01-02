// ---------------------------------------------------------------------------
// ui.js — shared design-system and DOM helpers. No side effects at module
// load, so it stays testable outside the browser. It imports only leaf
// helpers (overlay-history.js, sheet.js, prefetch.js) — never a page module.
// Never logs data: nothing in this module (or the app) writes to the console.
// ---------------------------------------------------------------------------

import * as overlayHistory from './overlay-history.js';
import * as prefetch from './prefetch.js';
import * as sheet from './sheet.js';
import * as theme from './theme.js';
import * as i18n from './i18n.js';

/* ------------------------------------------------------------------ utils */

export function onReady(fn) {
  if (typeof document === 'undefined') return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', fn, { once: true });
  } else {
    fn();
  }
}

/**
 * Minimal element builder.
 * el('button', { class: 'btn', onClick }, 'Label', el('span', {}, 'x'))
 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value; // trusted, app-authored markup only
    else if (key === 'value' && 'value' in node) {
      // Form controls: keep the live property and the initial attribute in
      // sync (the Node DOM shim has no default-value reflection).
      node.value = value === null || value === undefined ? '' : String(value);
      node.setAttribute('value', node.value);
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'dataset') {
      for (const [dataKey, dataValue] of Object.entries(value)) {
        node.dataset[dataKey] = dataValue;
      }
    } else if (BOOLEAN_ATTRIBUTES.has(key)) {
      // Boolean attributes are true by presence: `disabled="false"` would
      // still disable the control. Set the property and remove the attribute
      // when false.
      const enabled = Boolean(value);
      const attribute = key === 'readOnly' ? 'readonly' : key;
      if (enabled) node.setAttribute(attribute, '');
      else node.removeAttribute(attribute);
      if (key in node) node[key] = enabled;
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  for (const child of children.flat()) {
    if (child == null) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

const DATE_FORMATTERS = new Map();

function dateLocale() {
  return i18n.getLanguage() === 'bg' ? 'bg-BG' : 'en-GB';
}

function dateFormatter(kind) {
  const locale = dateLocale();
  const key = `${kind}:${locale}`;
  let formatter = DATE_FORMATTERS.get(key);
  if (!formatter) {
    const options = kind === 'date'
      ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }
      : {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'UTC',
        };
    formatter = new Intl.DateTimeFormat(locale, options);
    DATE_FORMATTERS.set(key, formatter);
  }
  return formatter;
}

const CLINIC_TIMEZONE = 'Europe/Sofia';

function calendarDateParts(instant, timeZone) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
  try {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone }).formatToParts(instant);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).formatToParts(instant);
  }
}

/**
 * Calendar date (YYYY-MM-DD) for an instant in an IANA time zone.
 * Defaults to the clinic timezone (Europe/Sofia). `addDays` shifts the
 * calendar day after resolving the local date, so DST transitions never
 * move the result by an extra day.
 */
export function isoCalendarDate(
  value = new Date(),
  { timeZone = CLINIC_TIMEZONE, addDays = 0 } = {},
) {
  const instant = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(instant.getTime())) return '';
  const fields = {};
  for (const part of calendarDateParts(instant, timeZone)) {
    if (part.type === 'year' || part.type === 'month' || part.type === 'day') {
      fields[part.type] = Number(part.value);
    }
  }
  const delta = Number.isFinite(Number(addDays)) ? Math.trunc(Number(addDays)) : 0;
  const date = new Date(Date.UTC(fields.year, fields.month - 1, fields.day + delta));
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDate(iso) {
  if (typeof iso !== 'string' || iso.trim() === '') return null;
  const value = iso.trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00Z`)
    : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** ISO-8601 (UTC) -> "26 Oct 2026". Returns null when unparseable. */
export function formatDate(iso) {
  const date = parseDate(iso);
  return date ? dateFormatter('date').format(date) : null;
}

/** ISO-8601 (UTC) -> "26 Oct 2026, 13:00". Returns null when unparseable. */
export function formatDateTime(iso) {
  const date = parseDate(iso);
  return date ? dateFormatter('datetime').format(date) : null;
}

/** Fallback display for any date-like field. */
export function displayDate(iso) {
  return formatDate(iso) || 'Not recorded';
}

/**
 * ISO-8601 (UTC) -> compact relative label ("just now", "5 minutes ago",
 * "yesterday", "3 days ago", then the absolute date). Returns '' when
 * unparseable. Used for conversation-history timestamps.
 */
export function formatRelativeTime(iso) {
  const date = parseDate(iso);
  if (!date) return '';
  const deltaSeconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (deltaSeconds < 0) return formatDateTime(iso) || '';
  if (deltaSeconds < 45) return 'just now';
  const minutes = Math.round(deltaSeconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(deltaSeconds / 3600);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(deltaSeconds / 86400);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return formatDate(iso) || '';
}

/* ------------------------------------------------------------- role labels */

const ROLE_LABELS = {
  doctor: 'Doctor',
  nurse: 'Nurse',
  clinical_admin: 'Admin',
};

export function roleLabel(role) {
  if (typeof role !== 'string' || role.trim() === '') return 'Unknown role';
  return ROLE_LABELS[role] || role.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** Colored role pill, matching the staff table's per-role hue tags. */
export function roleBadge(role) {
  return el('span', {
    class: `badge badge--role badge--role-${role}`,
    text: roleLabel(role),
  });
}

/* ------------------------------------------------------- icons + avatars */
// Inline SVG line icons (24x24, stroke = currentColor). App-authored markup
// only: no icon fonts, no external sprite sheets, no CDN requests.

const BOOLEAN_ATTRIBUTES = new Set([
  'disabled',
  'hidden',
  'checked',
  'selected',
  'required',
  'multiple',
  'readOnly',
]);

const SVG_OPEN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';

export const ICONS = {
  home: `${SVG_OPEN}<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"/></svg>`,
  users: `${SVG_OPEN}<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3 2.8-4.7 5.5-4.7s4.9 1.7 5.5 4.7"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.6c2.3.2 4 1.8 4.5 4.4"/></svg>`,
  shield: `${SVG_OPEN}<path d="M12 3 5 5.8v5.3c0 4.6 2.9 8 7 9.2 4.1-1.2 7-4.6 7-9.2V5.8z"/><path d="m9.2 11.8 2 2 3.6-3.8"/></svg>`,
  search: `${SVG_OPEN}<circle cx="11" cy="11" r="6.5"/><path d="m20 20-3.6-3.6"/></svg>`,
  sparkles: `${SVG_OPEN}<path d="M11 3.5 12.6 7.9 17 9.5l-4.4 1.6L11 15.5 9.4 11.1 5 9.5l4.4-1.6z"/><path d="m18.4 15 .7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/></svg>`,
  flask: `${SVG_OPEN}<path d="M9.5 3h5"/><path d="M10.5 3v5.2L5.8 17a2 2 0 0 0 1.7 3h9a2 2 0 0 0 1.7-3l-4.7-8.8V3"/><path d="M8 14h8"/></svg>`,
  copy: `${SVG_OPEN}<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>`,
  check: `${SVG_OPEN}<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>`,
  alert: `${SVG_OPEN}<path d="M12 4.5 21 19.5H3z"/><path d="M12 10v4"/><path d="M12 16.8v.2"/></svg>`,
  chevronRight: `${SVG_OPEN}<path d="m9 6 6 6-6 6"/></svg>`,
  chevronLeft: `${SVG_OPEN}<path d="m15 6-6 6 6 6"/></svg>`,
  chevronDown: `${SVG_OPEN}<path d="m6 9 6 6 6-6"/></svg>`,
  arrowLeft: `${SVG_OPEN}<path d="M19 12H5"/><path d="m11 6-6 6 6 6"/></svg>`,
  x: `${SVG_OPEN}<path d="M6 6 18 18"/><path d="M18 6 6 18"/></svg>`,
  plus: `${SVG_OPEN}<path d="M12 5v14"/><path d="M5 12h14"/></svg>`,
  send: `${SVG_OPEN}<path d="m21 3-9.5 9.5"/><path d="M21 3 14.5 21l-3-7.5-7.5-3z"/></svg>`,
  mic: `${SVG_OPEN}<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/><path d="M9 21h6"/></svg>`,
  stop: `${SVG_OPEN}<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none"/></svg>`,
  pencil: `${SVG_OPEN}<path d="m4 20 4.4-1 10.1-10.1a2.1 2.1 0 0 0-3-3L5.4 16z"/><path d="m13.8 6.6 3.6 3.6"/></svg>`,
  pin: `${SVG_OPEN}<path d="m15 4 5 5-3 1-4 4-1 4-5-5 4-1 4-4z"/><path d="m9 15-5 5"/></svg>`,
  paperclip: `${SVG_OPEN}<path d="m20.5 11.5-8.4 8.4a5 5 0 0 1-7.1-7.1l9-9a3.4 3.4 0 0 1 4.8 4.8l-8.9 8.9a1.8 1.8 0 0 1-2.5-2.5l8.2-8.2"/></svg>`,
  file: `${SVG_OPEN}<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>`,
  download: `${SVG_OPEN}<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>`,
  info: `${SVG_OPEN}<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><path d="M12 8.2v.2"/></svg>`,
  help: `${SVG_OPEN}<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.9.6c0 1.7-2.5 2-2.5 3.5"/><path d="M12 16.6v.2"/></svg>`,
  logout: `${SVG_OPEN}<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="m10 8-4 4 4 4"/><path d="M6 12h9"/></svg>`,
  clipboard: `${SVG_OPEN}<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4.5V3.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1"/><path d="M9 10h6"/><path d="M9 14h6"/></svg>`,
  capsule: `${SVG_OPEN}<path d="M10.5 4.5 4.5 10.5a4.2 4.2 0 0 0 6 6l6-6a4.2 4.2 0 0 0-6-6z"/><path d="m7.5 7.5 6 6"/></svg>`,
  calendar: `${SVG_OPEN}<rect x="4" y="5" width="16" height="16" rx="2"/><path d="M8 3v4"/><path d="M16 3v4"/><path d="M4 10h16"/></svg>`,
  clock: `${SVG_OPEN}<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3 2"/></svg>`,
  mail: `${SVG_OPEN}<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 7 8.5 6 8.5-6"/></svg>`,
  bell: `${SVG_OPEN}<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>`,
  menu: `${SVG_OPEN}<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/></svg>`,
  chart: `${SVG_OPEN}<path d="M4 20h16"/><path d="M7 16v-5"/><path d="M12 16V6"/><path d="M17 16v-8"/></svg>`,
  terminal: `${SVG_OPEN}<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3"/><path d="M13 15h4"/></svg>`,
};

/** Inline SVG icon element. Decorative: names are always adjacent text. */
export function icon(name, className = '') {
  return el('span', {
    class: className ? `icon ${className}` : 'icon',
    'aria-hidden': 'true',
    html: ICONS[name] || ICONS.info,
  });
}

/** Initials for an avatar circle (first letters of first and last words). */
export function initials(name) {
  const words = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  const first = words[0][0] || '';
  const last = words.length > 1 ? words[words.length - 1][0] || '' : '';
  return (first + last).toUpperCase() || '?';
}

/** Deterministic avatar hue class (stable per name). */
export function avatarTone(name) {
  const text = String(name || '');
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) % 997;
  }
  return `avatar--${(hash % 6) + 1}`;
}

const DOCTOR_PORTRAITS = [
  'assets/images/doctors/doctor-1.jpg',
  'assets/images/doctors/doctor-2.jpg',
  'assets/images/doctors/doctor-3.jpg',
  'assets/images/doctors/doctor-4.jpg',
];

// The three canonical demo accounts have their own AI-generated demo portraits.
// Look them up by the seeded email first (stable even if the display name is
// edited) and by display name as a fallback when the demo email is overridden.
// Other accounts keep the existing behavior: doctors draw from the local demo
// portrait pool and nurses/admins use their initials.
const SEEDED_STAFF_PORTRAITS = new Map([
  ['admin@example.com', 'assets/images/staff/admin-1.jpg'],
  ['системен администратор', 'assets/images/staff/admin-1.jpg'],
  ['администратор системен', 'assets/images/staff/admin-1.jpg'],
  ['doctor@example.com', 'assets/images/staff/doctor-1.jpg'],
  ['д-р георги иванов', 'assets/images/staff/doctor-1.jpg'],
  ['nurse@example.com', 'assets/images/staff/nurse-1.jpg'],
  ['мария николова', 'assets/images/staff/nurse-1.jpg'],
]);

function seededStaffPortrait(user) {
  if (!user) return null;
  for (const candidate of [user.email, user.display_name]) {
    const key = String(candidate || '').trim().toLowerCase();
    if (key && SEEDED_STAFF_PORTRAITS.has(key)) {
      return SEEDED_STAFF_PORTRAITS.get(key);
    }
  }
  return null;
}

function stablePortraitIndex(seed) {
  const text = String(seed || 'doctor');
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) % 9973;
  }
  return hash % DOCTOR_PORTRAITS.length;
}

/** A stable local demo portrait for a doctor identity. */
export function doctorPortrait(seed) {
  const text = String(seed || '').toLowerCase();
  // Keep the seeded demo doctor's portrait aligned with the seeded persona.
  if (text.includes('георги иванов') || text.includes('georgi ivanov')) {
    return SEEDED_STAFF_PORTRAITS.get('doctor@example.com');
  }
  return DOCTOR_PORTRAITS[stablePortraitIndex(seed)];
}

/**
 * Avatar for a staff/user identity. The seeded Admin, Doctor and Nurse each
 * have a dedicated AI-generated demo portrait; other doctors draw from the
 * local portrait pool, and unknown nurses/admins keep the initials circle.
 */
export function avatarForUser(user, { size = '', label = '' } = {}) {
  const name = user && (user.display_name || user.email || '?');
  const isDoctor = Boolean(
    user && Array.isArray(user.roles) && user.roles.includes('doctor')
  );
  const seededPhoto = seededStaffPortrait(user);
  return avatar(name, {
    size,
    label,
    photo: seededPhoto || (isDoctor ? doctorPortrait(`${user.id || ''}|${name}`) : null),
  });
}

/** Avatar for a known doctor (e.g. an appointment's doctor display record). */
export function doctorAvatar(seed, { size = '', label = '' } = {}) {
  return avatar(seed, { size, label, photo: doctorPortrait(seed) });
}

/** Colored initials circle (decorative; the display name is always nearby). */
export function avatar(name, { size = '', label = '', photo = null } = {}) {
  const sizeClass = size ? ` avatar--${size}` : '';
  if (photo) {
    return el('span', {
      class: `avatar avatar--photo${sizeClass}`,
      'aria-hidden': label ? null : 'true',
      'aria-label': label || null,
    },
    el('img', {
      class: 'avatar__img',
      src: photo,
      alt: '',
      width: '128',
      height: '128',
      decoding: 'async',
    }));
  }
  return el('span', {
    class: `avatar ${avatarTone(name)}${sizeClass}`.trim(),
    'aria-hidden': label ? null : 'true',
    'aria-label': label || null,
    text: initials(name),
  });
}

/* ---------------------------------------------------------- keyboard chips */

/**
 * A <kbd> chip for a real keyboard shortcut (e.g. "⌘K", "Enter"). Used in
 * search/command affordances and the command-menu footer. `keys` accepts one
 * label or an array rendered as "Shift+Enter".
 */
export function kbdChip(...keys) {
  return el('kbd', { class: 'kbd', text: keys.flat().filter(Boolean).join('+') });
}

/* ---------------------------------------------------- motion + transitions */

/**
 * True when the user asked for reduced motion. Used to skip view transitions
 * (everything else is handled by the CSS prefers-reduced-motion rules).
 */
export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

/**
 * Small wrapper around `document.startViewTransition` for section/panel swaps
 * (patient tabs, history expand/collapse, command menu open/close, dialogs).
 * Feature-detected with a graceful fallback: without support — or under
 * prefers-reduced-motion — `update` runs immediately and the returned object
 * mimics the ViewTransition shape (finished/ready/updateCallbackDone promises,
 * a no-op skipTransition). Update functions are synchronous DOM swaps, exactly
 * what the API expects. Stable `view-transition-name`s live in styles.css on
 * the main content regions (unique per visible element).
 */
export function withViewTransition(update) {
  const run = typeof update === 'function' ? update : () => undefined;
  const start =
    typeof document !== 'undefined' && typeof document.startViewTransition === 'function'
      ? document.startViewTransition.bind(document)
      : null;
  if (start === null || prefersReducedMotion()) {
    const result = run();
    return {
      updateCallbackDone: Promise.resolve(result),
      ready: Promise.resolve(result),
      finished: Promise.resolve(result),
      skipTransition() {},
    };
  }
  return start(run);
}

/* ---------------------------------------------------------- heart loader */

// THE loading indicator of the app (owner request 2026-10-27): the anatomical
// heart PNG (local asset, transparent background — no plate behind it in
// either theme). It supersedes the shimmer skeletons and the emoji thinking
// ticker (both removed).
const HEART_LOADER_SRC = 'assets/images/heart-loader.png';

/**
 * Decorative heart loader with a gentle "lub-dub" heartbeat (styles.css
 * `heart-beat`: pure transform keyframes, no fill-mode — interruptible per
 * DESIGN.md item 11). Sizes: 'sm' (~28px, compact regions/rows), 'md' (~48px,
 * default), 'lg' (~72px, the AI answer region) — class-based sizing only.
 * The image is decorative (alt="", aria-hidden): the surrounding region owns
 * the `role="status"` announcement. `label` renders the visible caption under
 * the heart; pass `label: ''` when the surrounding state panel already carries
 * the status text. prefers-reduced-motion: the pulse freezes to a static
 * image (global CSS rule).
 */
export function heartLoader({ size = 'md', label = 'Loading' } = {}) {
  return el('div', { class: `heart-loader heart-loader--${size}` },
    el('img', {
      class: 'heart-loader__img',
      src: HEART_LOADER_SRC,
      alt: '',
      'aria-hidden': 'true',
    }),
    label ? el('p', { class: 'heart-loader__label', text: `${label}\u2026` }) : null,
  );
}

/* ------------------------------------------------- hero loading regions */

/**
 * Loading placeholder for HERO-ish async regions (patient header card, AI
 * answer turn, dashboard welcome). The DOM contract is the ready-transition
 * contract kept from the former blur-slab visual: the container carries
 * `.blur-region.is-loading` while pending, and `markBlurReady` flips
 * `.is-ready` so the real content sharpens in via the `blur-in` transition
 * (styles.css — class toggles only, never a style write). The visual is the
 * heart loader since 2026-10-27 (the historical `blur*` names are kept
 * because callers and tests bind to this contract). Variants: 'hero' and
 * 'welcome' take the md heart, 'answer' the lg heart of the AI answer region.
 * prefers-reduced-motion swaps instantly (global rule).
 */
export function blurPlaceholderNode({ label = 'Loading', variant = 'hero' } = {}) {
  return el('div', {
    class: `blur-placeholder blur-placeholder--${variant}`,
    role: 'status',
    'aria-live': 'polite',
  }, heartLoader({ size: variant === 'answer' ? 'lg' : 'md', label }));
}

export function renderBlurPlaceholder(container, options = {}) {
  if (!container || !container.classList) return null;
  clear(container);
  container.classList.add('blur-region');
  container.classList.remove('is-ready');
  container.classList.add('is-loading');
  const holder = blurPlaceholderNode(options);
  container.append(holder);
  return holder;
}

/**
 * Mark a blur region ready: the placeholder is replaced by the caller's real
 * content (render it first), and the `is-ready` class triggers the blur-in
 * transition. Safe to call repeatedly (class toggling is re-targetable).
 */
export function markBlurReady(container) {
  if (!container || !container.classList) return;
  container.classList.remove('is-loading');
  container.classList.add('is-ready');
}

/* ------------------------------------------------- command shortcut label */

function detectPlatform() {
  const nav = typeof navigator === 'undefined' ? null : navigator;
  if (!nav) return '';
  const data = nav.userAgentData && nav.userAgentData.platform;
  if (typeof data === 'string' && data.trim() !== '') return data;
  if (typeof nav.platform === 'string' && nav.platform.trim() !== '') return nav.platform;
  if (typeof nav.userAgent === 'string' && nav.userAgent.trim() !== '') return nav.userAgent;
  return '';
}

/**
 * Platform-neutral ⌘K chip label: "⌘K" on Apple platforms, "Ctrl K"
 * elsewhere, "Ctrl/⌘ K" when the platform cannot be determined. Pass a
 * platform string to test the mapping.
 */
// --- Assistant identity --------------------------------------------------
// The site favicon doubles as the assistant's identity image.
const ASSISTANT_LOGO_SRC = 'assets/images/favicon.svg';

export function assistantAvatar({ size = '' } = {}) {
  return el('img', {
    class: size ? `ai-avatar ai-avatar--${size}` : 'ai-avatar',
    src: ASSISTANT_LOGO_SRC,
    alt: '',
    'aria-hidden': 'true',
  });
}

export function assistantTurnHead() {
  return el(
    'div',
    { class: 'ai-turn__head' },
    assistantAvatar({ size: 'sm' }),
    el('span', { class: 'ai-turn__name', text: 'Assistant' }),
  );
}

export function commandShortcutLabel(platform = null) {
  const value = platform == null ? detectPlatform() : String(platform);
  if (/mac|iphone|ipad|ipod/i.test(value)) return '\u2318K';
  if (value.trim() === '') return 'Ctrl/\u2318 K';
  return 'Ctrl K';
}

/** Rewrite every `data-command-shortcut` chip for the current platform. */
export function applyCommandShortcutLabels(root) {
  const scope = root || (typeof document !== 'undefined' ? document : null);
  if (!scope) return;
  const label = commandShortcutLabel();
  for (const node of scope.querySelectorAll('[data-command-shortcut]')) {
    node.textContent = label;
  }
}

/* ---------------------------------------------------------- patient cards */

function firstValueOf(source, keys) {
  for (const key of keys) {
    const value = source ? source[key] : null;
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
}

export function patientName(patient) {
  return (
    firstValueOf(patient, ['display_name', 'name', 'full_name']) ||
    [patient.first_name, patient.last_name].filter(Boolean).join(' ') ||
    'Patient'
  );
}

export function patientMrn(patient) {
  return (
    firstValueOf(patient, ['mrn', 'medical_record_number', 'record_number']) ||
    null
  );
}

export function patientBirthDate(patient) {
  return firstValueOf(patient, ['birth_date', 'date_of_birth', 'dob']);
}

export function patientSex(patient) {
  return firstValueOf(patient, ['sex', 'gender']);
}

export function patientId(patient) {
  return patient ? patient.id || patient.patient_id : null;
}

const SEX_LABELS = {
  male: 'Male',
  female: 'Female',
  m: 'Male',
  f: 'Female',
};

export function patientSexLabel(value) {
  const raw = value == null ? '' : String(value).trim();
  if (!raw) return null;
  return SEX_LABELS[raw.toLowerCase()] || raw;
}

/**
 * Build the "Born <date> • <sex>" line as separate text nodes so the i18n
 * translator can localize each phrase and restore it on language change.
 */
export function patientMetaNodes(birth, sex, { fallback = null } = {}) {
  const nodes = [];
  if (birth) {
    nodes.push(el('span', {}, 'Born '), el('span', {}, birth));
  } else if (fallback) {
    nodes.push(el('span', {}, fallback));
  }
  const label = patientSexLabel(sex);
  if (label) {
    if (nodes.length > 0) nodes.push(document.createTextNode(' \u2022 '));
    nodes.push(el('span', {}, label));
  }
  return nodes;
}

/**
 * Dashboard/search patient card: initials avatar, bold name, MRN, date of
 * birth + sex, chevron. Real fields only — no invented vitals, insurers, or
 * visit dates. The whole card is the patient link.
 */
export function renderPatientCard(patient) {
  const id = patientId(patient);
  const name = patientName(patient);
  const birth = formatDate(patientBirthDate(patient));
  const sex = patientSex(patient);
  const metaNodes = patientMetaNodes(birth, sex);

  const body = [
    el('p', { class: 'patient-card__name', text: name }),
    el('p', { class: 'patient-card__mrn mono', text: `MRN: ${patientMrn(patient) || 'Not recorded'}` }),
    metaNodes.length > 0 ? el('p', { class: 'patient-card__meta' }, ...metaNodes) : null,
  ];

  const inner = [
    avatar(name, { size: 'lg' }),
    el('div', { class: 'patient-card__body' }, body),
    el('span', { class: 'patient-card__chevron', 'aria-hidden': 'true', html: ICONS.chevronRight }),
  ];

  if (!id) {
    return el('div', { class: 'patient-card card' }, inner);
  }
  return el('a', {
    class: 'patient-card card',
    href: `patient.html?id=${encodeURIComponent(id)}`,
    // Hover/focus intent prefetch target (prefetch.js): hovering or tabbing
    // onto the card warms the patient-detail data through cache.js.
    'data-prefetch-patient': String(id),
  }, inner);
}

/* --------------------------------------------------------------- loading */

/**
 * Centered heart-loader placeholder for async regions (tables, lists,
 * sections): the anatomical heart pulses while the data loads and the region's
 * label is announced through the `role="status"` wrapper and its visible
 * caption. The placeholder is always replaced atomically by the real renderer.
 * Sizing rule (DESIGN.md "Heart loader"): every full-region load takes the md
 * heart (rows and cards alike); sm is for compact regions/rows and lg for the
 * AI answer region. The signature is kept unchanged for the existing call
 * sites: `rows` (former shimmer row count) and `variant` are still accepted —
 * `variant` selects the documented size, `rows` is honoured in name only now
 * that the loader is a single centered indicator.
 */
export function renderLoading(container, { label = 'Loading', rows = 5, variant = 'rows', wrapperTag = 'div' } = {}) {
  clear(container);
  const sizeByVariant = { rows: 'md', cards: 'md' };
  const size = sizeByVariant[variant] || 'md';
  container.append(
    el(wrapperTag, { class: 'loading-block', role: 'status', 'aria-live': 'polite' },
      heartLoader({ size, label }),
    ),
  );
}

/**
 * Tiny "Updating…" indicator for stale-while-revalidate background refreshes.
 * The cached content stays on screen; the chip only signals that a refresh is
 * running. Safe to call with on=true/false repeatedly.
 */
export function setSyncIndicator(container, on) {
  if (!container) return;
  const existing = container.querySelector('.sync-chip');
  if (on) {
    if (!existing) {
      const tag = String(container.tagName || '').toUpperCase() === 'UL' ? 'li' : 'p';
      container.append(el(tag, { class: 'sync-chip', role: 'status', text: 'Updating\u2026' }));
    }
  } else if (existing && typeof container.removeChild === 'function') {
    container.removeChild(existing);
  }
}

/* ------------------------------------------------------------ empty/error */

export function renderEmptyState(container, { title = 'Nothing here yet', message = '', headingTag = 'h2' } = {}) {
  clear(container);
  container.append(
    el('div', { class: 'state-panel state-panel--empty' },
      el(headingTag, { class: 'state-panel__title', text: title }),
      message ? el('p', { class: 'state-panel__text', text: message }) : null,
    ),
  );
}

/**
 * Friendly, actionable error panel. Never renders raw error objects or stack
 * traces; shows the contract's generic message plus a request id for reports.
 * 401 states link back to sign-in.
 */
export function renderErrorState(container, error, { title, onRetry, describe, headingTag = 'h2' } = {}) {
  const info = describe
    ? describe(error)
    : { title: 'Something went wrong', message: 'Please try again.', retryable: true };

  clear(container);
  const status = error && typeof error === 'object' ? error.status : null;
  const art =
    status === 404
      ? 'assets/images/error-404.svg'
      : status === 0 || (typeof status === 'number' && status >= 500)
        ? 'assets/images/error-connection.svg'
        : null;
  const body = el('div', { class: 'state-panel__body' },
    art
      ? el('img', {
          class: 'state-panel__art',
          src: art,
          alt: '',
          'aria-hidden': 'true',
          loading: 'lazy',
          decoding: 'async',
        })
      : null,
    el('div', { class: 'state-panel__copy' },
      el(headingTag, { class: 'state-panel__title', text: title || info.title }),
      el('p', { class: 'state-panel__text', text: info.message }),
    ),
  );
  const panel = el('div', {
    class: `state-panel state-panel--error${art ? ' state-panel--with-art' : ''}`,
    role: 'alert',
  }, body);

  const actions = el('div', { class: 'state-panel__actions' });

  if (status === 401) {
    actions.append(el('a', { class: 'btn btn-primary', href: 'index.html' }, 'Go to sign in'));
  }
  if (onRetry && info.retryable) {
    actions.append(el('button', { class: 'btn btn-secondary', type: 'button', onClick: onRetry }, 'Try again'));
  }
  if (actions.childNodes.length > 0) panel.append(actions);

  const requestId = error && typeof error === 'object' ? error.requestId : null;
  if (requestId) {
    panel.append(
      el('p', { class: 'state-panel__meta', text: `Request ID: ${requestId}` }),
    );
  }
  container.append(panel);

  // Network failures also get the persistent global banner with a retry action.
  if (status === 0) {
    showGlobalBanner({
      tone: 'danger',
      message: 'Backend unreachable — the service did not respond.',
      actionLabel: 'Retry',
      onAction: onRetry || null,
    });
  }
}

/* ------------------------------------------------------------- busy state */

export function setBusy(button, busy, busyLabel = 'Working…') {
  if (!button) return;
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = busyLabel;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

/* ------------------------------------------------------------- pagination */

function pageWindow(currentPage, pageCount) {
  const pages = [];
  const start = Math.max(1, Math.min(currentPage - 2, pageCount - 4));
  const end = Math.min(pageCount, start + 4);
  for (let page = Math.max(1, start); page <= end; page += 1) pages.push(page);
  return pages;
}

/**
 * Renders "Showing X–Y of Z" plus numbered prev/next pagination for the
 * contract's Page shape { total, limit, offset }. onChange receives a new offset.
 */
export function renderPagination(container, { total, limit, offset, onChange, itemLabel = 'records', count = null }) {
  clear(container);
  const safeLimit = Math.max(1, limit || 20);
  const safeOffset = Math.max(0, offset || 0);
  if (!Number.isFinite(total) || total <= 0 || typeof onChange !== 'function') return;

  const pageCount = Math.ceil(total / safeLimit);
  const currentPage = Math.floor(safeOffset / safeLimit) + 1;
  const first = safeOffset + 1;
  const shown = Number.isFinite(count) ? count : safeLimit;
  const last = Math.min(safeOffset + shown, total);

  const summary = el('p', {
    class: 'pagination__summary',
    text: `Showing ${first}\u2013${last} of ${total} ${itemLabel}`,
  });

  const list = el('ul', { class: 'pagination__list' });
  const goTo = (page) => onChange(Math.max(0, Math.min(page - 1, pageCount - 1)) * safeLimit);

  const prev = el('li', {},
    el('button', {
      class: 'btn btn-secondary btn-sm btn-icon hit-slop',
      type: 'button',
      disabled: currentPage <= 1 ? true : null,
      'aria-label': 'Previous page',
      onClick: () => goTo(currentPage - 1),
    }, icon('chevronLeft', 'icon--sm'), el('span', { class: 'visually-hidden', text: 'Previous' })),
  );
  list.append(prev);

  const pages = pageWindow(currentPage, pageCount);
  if (pages[0] > 1) {
    list.append(el('li', { class: 'pagination__ellipsis', 'aria-hidden': 'true', text: '\u2026' }));
  }
  for (const page of pages) {
    const isCurrent = page === currentPage;
    list.append(el('li', {},
      el('button', {
        class: isCurrent ? 'btn btn-page btn-sm is-current hit-slop' : 'btn btn-page btn-sm hit-slop',
        type: 'button',
        'aria-label': `Page ${page}`,
        'aria-current': isCurrent ? 'page' : null,
        onClick: () => goTo(page),
      }, String(page)),
    ));
  }
  if (pages[pages.length - 1] < pageCount) {
    list.append(el('li', { class: 'pagination__ellipsis', 'aria-hidden': 'true', text: '\u2026' }));
  }

  list.append(el('li', {},
    el('button', {
      class: 'btn btn-secondary btn-sm btn-icon hit-slop',
      type: 'button',
      disabled: currentPage >= pageCount ? true : null,
      'aria-label': 'Next page',
      onClick: () => goTo(currentPage + 1),
    }, icon('chevronRight', 'icon--sm'), el('span', { class: 'visually-hidden', text: 'Next' })),
  ));

  container.append(
    el('div', { class: 'pagination' },
      summary,
      el('nav', { class: 'pagination__nav', 'aria-label': 'Pagination' }, list),
    ),
  );
}

/* ------------------------------------------------------------- global banner */

let retryHandler = null;

export function setRetryHandler(fn) {
  retryHandler = typeof fn === 'function' ? fn : null;
}

export function hideGlobalBanner() {
  if (typeof document === 'undefined') return;
  const host = document.getElementById('global-status');
  if (host) clear(host);
}

export function showGlobalBanner({ tone = 'danger', message, actionLabel, onAction, dismissible = true }) {
  if (typeof document === 'undefined') return;
  let host = document.getElementById('global-status');
  if (!host) {
    host = el('div', { id: 'global-status', class: 'global-status', role: 'status', 'aria-live': 'polite' });
    document.body.prepend(host);
  }
  clear(host);

  const banner = el('div', { class: `banner banner--${tone}` },
    el('p', { class: 'banner__text', text: message }),
    el('div', { class: 'banner__actions' }),
  );
  const actions = banner.querySelector('.banner__actions');

  if (actionLabel) {
    actions.append(el('button', {
      class: 'btn btn-secondary btn-sm',
      type: 'button',
      onClick: () => {
        hideGlobalBanner();
        const handler = onAction || retryHandler;
        if (handler) handler();
      },
    }, actionLabel));
  }
  if (dismissible) {
    actions.append(el('button', {
      class: 'btn btn-ghost btn-sm hit-slop',
      type: 'button',
      'aria-label': 'Dismiss message',
      onClick: hideGlobalBanner,
    }, 'Dismiss'));
  }
  host.append(banner);
}

/* ------------------------------------------------------------- dialogs */

function ensureDialogHost() {
  let dialog = document.getElementById('app-dialog');
  if (dialog) return dialog;

  // The grab handle doubles as the swipe-to-dismiss surface on sheet widths
  // (≤620px): the sheet follows the finger and dismisses past a threshold with
  // cancel semantics — exactly like Esc, it never confirms (sheet.js).
  const grabber = el('div', { class: 'sheet-grabber', 'aria-hidden': 'true' });
  const closeButton = el('button', {
    class: 'dialog__close',
    type: 'button',
    'aria-label': 'Close',
    title: 'Close',
    html: ICONS.x,
  });
  dialog = el('dialog', {
    id: 'app-dialog',
    class: 'dialog',
    'aria-labelledby': 'app-dialog-title',
  },
    el('form', { class: 'dialog__inner', method: 'dialog' },
      grabber,
      el('div', { class: 'dialog__head' },
        el('span', {
          class: 'dialog__icon',
          id: 'app-dialog-icon',
          'aria-hidden': 'true',
          html: ICONS.shield,
        }),
        el('h2', { class: 'dialog__title', id: 'app-dialog-title' }),
        closeButton,
      ),
      el('div', { class: 'dialog__body', id: 'app-dialog-body' }),
      el('div', { class: 'dialog__actions', id: 'app-dialog-actions' }),
    ),
  );
  closeButton.addEventListener('click', () => closeDialog(dialog));
  document.body.append(dialog);
  sheet.attachSwipeToDismiss(dialog, {
    close: () => closeDialog(dialog),
    handle: grabber,
  });
  return dialog;
}

/**
 * One history entry per open dialog (predictive back, overlay-history.js):
 * Back dismisses the dialog first with its exit transition instead of leaving
 * the page. Released however the dialog closes (Esc, buttons, swipe-dismiss).
 */
function bindDialogOverlay(dialog) {
  sheet.resetSheetState(dialog);
  const overlay = overlayHistory.pushOverlay(() => closeDialog(dialog));
  const done = () => {
    dialog.removeEventListener('close', done);
    overlayHistory.releaseOverlay(overlay);
  };
  dialog.addEventListener('close', done);
}

/** Sets the dialog head icon tone (default shield). */
function setDialogIcon(dialog, { danger = false, glyph = 'shield' } = {}) {
  const iconNode = dialog.querySelector('#app-dialog-icon');
  if (!iconNode) return;
  iconNode.innerHTML = ICONS[glyph] || ICONS.shield;
  iconNode.classList.toggle('dialog__icon--danger', Boolean(danger));
}

function closeDialog(dialog, value) {
  // A native dialog can sit above another modal (the appointment form over the
  // voice scheduler). Chromium cannot snapshot that nested state reliably, so
  // close directly instead of starting a view transition.
  const nestedModal = typeof document !== 'undefined'
    && [...document.querySelectorAll('dialog[open]')].some((openDialog) => openDialog !== dialog);
  if (nestedModal) {
    if (typeof dialog.close === 'function' && dialog.open) dialog.close(value);
    else dialog.removeAttribute('open');
    return {};
  }
  // The close is wrapped in a view transition so overlays dismiss with the
  // shared exit transition where the browser supports it (instant fallback).
  // Return the transition handle: callers that immediately reuse the same
  // dialog must wait for its close event (openDialog's close() resolves then).
  return withViewTransition(() => {
    if (typeof dialog.close === 'function' && dialog.open) dialog.close(value);
    else dialog.removeAttribute('open');
  });
}

/**
 * Confirmation dialog for high-impact actions (logout now, admin role changes
 * and deactivation later). `details` optionally renders [{ label, value }]
 * definition rows in the confirmation modal's summary style. Resolves true
 * when confirmed, false otherwise.
 */
export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  details = [],
} = {}) {
  if (typeof document === 'undefined') return Promise.resolve(false);

  const dialog = ensureDialogHost();
  const titleNode = dialog.querySelector('#app-dialog-title');
  const body = clear(dialog.querySelector('#app-dialog-body'));
  const actions = clear(dialog.querySelector('#app-dialog-actions'));

  setDialogIcon(dialog, { danger, glyph: danger ? 'alert' : 'shield' });
  titleNode.textContent = title;
  body.append(el('p', { text: message }));

  const rows = Array.isArray(details) ? details.filter(Boolean) : [];
  if (rows.length > 0) {
    const list = el('dl', { class: 'confirm-details' });
    for (const row of rows) {
      list.append(
        el('dt', { text: String(row.label == null ? '' : row.label) }),
        el('dd', {}, row.value && row.value.nodeType ? row.value : String(row.value == null ? '' : row.value)),
      );
    }
    body.append(list);
  }

  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      dialog.removeEventListener('close', onClose);
      closeDialog(dialog);
      resolve(value);
    };
    const onClose = () => settle(false);

    actions.append(
      el('button', {
        class: 'btn btn-secondary hit-slop',
        type: 'button',
        autofocus: true,
        onClick: () => settle(false),
      }, cancelLabel),
      el('button', {
        class: danger ? 'btn btn-danger hit-slop' : 'btn btn-primary hit-slop',
        type: 'button',
        onClick: () => settle(true),
      }, confirmLabel),
    );

    dialog.addEventListener('close', onClose);
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
      bindDialogOverlay(dialog);
      const cancel = actions.querySelector('button');
      if (cancel) cancel.focus();
    } else if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      settle(window.confirm(`${title}\n\n${message}`));
    } else {
      settle(false);
    }
  });
}

/**
 * Modal dialog with app-authored body nodes and custom action buttons.
 * The native <dialog> traps focus while open; focus moves to the first action
 * on open and returns to the opener on close. Body and actions are cleared on
 * close (including Escape) so transient content such as a one-time password
 * never lingers in the DOM. onClose receives the close value.
 *
 * The returned `close()` resolves after the native close event, not merely
 * after scheduling it: callers can safely reuse the shared dialog for a
 * follow-up modal (e.g. appointment detail -> reschedule form/confirmation)
 * without the deferred close event clearing the new content.
 */
export function openDialog({ title = '', bodyNodes = [], actionNodes = [], onClose = null, icon: iconGlyph = 'info', danger = false } = {}) {
  if (typeof document === 'undefined') return { dialog: null, close: () => {} };

  const dialog = ensureDialogHost();
  dialog.querySelector('#app-dialog-title').textContent = title;
  setDialogIcon(dialog, { danger, glyph: iconGlyph });

  const body = clear(dialog.querySelector('#app-dialog-body'));
  for (const node of [bodyNodes].flat()) {
    if (node == null) continue;
    body.append(node.nodeType ? node : document.createTextNode(String(node)));
  }

  const actions = clear(dialog.querySelector('#app-dialog-actions'));
  for (const node of [actionNodes].flat()) {
    if (node == null) continue;
    actions.append(node.nodeType ? node : document.createTextNode(String(node)));
  }

  const opener =
    document.activeElement && typeof document.activeElement.focus === 'function'
      ? document.activeElement
      : null;

  let finished = false;
  let resolveClosed;
  const closed = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  const finish = (value) => {
    if (finished) return closed;
    finished = true;
    dialog.removeEventListener('close', onCloseEvent);
    clear(body);
    clear(actions);
    const markClosed = () => {
      dialog.removeEventListener('close', markClosed);
      resolveClosed();
    };
    if (dialog.open) dialog.addEventListener('close', markClosed);
    else markClosed();
    const transition = closeDialog(dialog, value);
    // Older browsers without <dialog>.close() have no close event; resolve
    // when the fallback update callback has removed the open attribute.
    if (
      typeof dialog.close !== 'function'
      && transition
      && transition.updateCallbackDone
      && typeof transition.updateCallbackDone.finally === 'function'
    ) {
      transition.updateCallbackDone.finally(markClosed);
    }
    if (opener) opener.focus();
    if (typeof onClose === 'function') onClose(value);
    return closed;
  };
  const onCloseEvent = () => finish(dialog.returnValue);
  dialog.addEventListener('close', onCloseEvent);

  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
    bindDialogOverlay(dialog);
    const first = actions.querySelector('button');
    if (first) first.focus();
  }
  return { dialog, close: finish };
}

/** Read-only dialog ("About"). */
export function infoDialog({ title = 'About', bodyHTML = '' } = {}) {
  if (typeof document === 'undefined') return;
  const dialog = ensureDialogHost();
  dialog.querySelector('#app-dialog-title').textContent = title;
  setDialogIcon(dialog, { danger: false, glyph: 'info' });

  const body = clear(dialog.querySelector('#app-dialog-body'));
  const fragment = el('div', {});
  fragment.innerHTML = bodyHTML; // app-authored static copy only
  body.append(fragment);

  const actions = clear(dialog.querySelector('#app-dialog-actions'));
  actions.append(el('button', {
    class: 'btn btn-primary hit-slop',
    type: 'button',
    autofocus: true,
    onClick: () => closeDialog(dialog),
  }, 'Close'));

  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
    bindDialogOverlay(dialog);
  } else if (typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(title);
  }
}

const ABOUT_HTML = `
  <p><strong>MediCore Clinical Platform</strong> &middot; version 1.0.</p>
`;

export function openAbout() {
  infoDialog({ title: 'About', bodyHTML: ABOUT_HTML });
}

/** Wires every "About" control in the page chrome. */
export function wireFooterDialogs(root) {
  const scope = root || (typeof document !== 'undefined' ? document : null);
  if (!scope) return;
  for (const button of scope.querySelectorAll('[data-open-about]')) {
    button.addEventListener('click', openAbout);
  }
}

/**
 * Mounts the language and theme switchers into one right-aligned group.
 * Public headers keep both controls in a shared actions container so they stay
 * adjacent on wide screens; a missing container is created for older markup.
 */
export function mountHeaderSwitchers(header, actionsClass) {
  if (!header || typeof document === 'undefined' || !actionsClass) return null;
  let actions = header.querySelector(`.${actionsClass}`);
  if (!actions) {
    actions = el('div', { class: actionsClass });
    header.append(actions);
  }
  if (!actions.querySelector('.language-switcher')) i18n.mountSwitcher(actions);
  if (!actions.querySelector('.theme-switcher')) theme.mountSwitcher(actions);
  return actions;
}

/* -------------------------------------------------------------- app chrome */

const NAV_ICONS = {
  dashboard: 'home',
  patients: 'users',
  appointments: 'calendar',
  'lab-reviews': 'flask',
  ai: 'sparkles',
  messages: 'mail',
  admin: 'shield',
  analytics: 'chart',
  logs: 'terminal',
};

function renderNav(navNode, navItems, activeKey) {
  clear(navNode);
  const list = el('ul', { class: 'site-nav__list' });
  for (const item of navItems) {
    const isActive = item.key === activeKey;
    list.append(el('li', {},
      el('a', {
        class: isActive ? 'site-nav__link is-active' : 'site-nav__link',
        href: item.href,
        'aria-current': isActive ? 'page' : null,
      }, icon(NAV_ICONS[item.key] || 'chevronRight'), item.label),
    ));
  }
  navNode.append(list);
}

async function requestLogout(onLogout) {
  const confirmed = await confirmDialog({
    title: 'Sign out',
    message: 'Sign out? Your session ends and protected pages will require signing in again.',
    confirmLabel: 'Sign out',
    danger: false,
  });
  if (confirmed && onLogout) await onLogout();
}

function renderUserArea(host, user, onLogout) {
  clear(host);
  const languageSwitcher = i18n.mountSwitcher();
  const themeSwitcher = theme.mountSwitcher();
  if (!user) {
    if (languageSwitcher) host.append(languageSwitcher);
    if (themeSwitcher) host.append(themeSwitcher);
    host.append(
      el('div', { class: 'user-chip' },
        el('span', { class: 'user-chip__name', text: 'Not signed in' }),
      ),
      el('a', { class: 'btn btn-primary btn-sm', href: 'index.html' }, 'Sign in'),
    );
    return;
  }

  const roles = Array.isArray(user.roles) ? user.roles : [];
  const roleText = roles.length > 0 ? roles.map(roleLabel).join(', ') : 'No role assigned';

  if (languageSwitcher) host.append(languageSwitcher);
  if (themeSwitcher) host.append(themeSwitcher);
  host.append(
    el('div', { class: 'user-chip' },
      avatarForUser(user, { size: 'sm' }),
      el('div', { class: 'user-chip__text' },
        el('span', { class: 'user-chip__name', text: user.display_name || user.email || 'Signed in' }),
        el('span', { class: 'user-chip__role', text: roleText }),
      ),
    ),
    el('button', {
      class: 'btn btn-secondary btn-sm user-logout',
      type: 'button',
      onClick: () => requestLogout(onLogout),
    }, icon('logout', 'icon--sm'), 'Sign out'),
  );
}

function setupMobileChrome() {
  if (typeof document === 'undefined') return;
  const topbar = document.querySelector('.topbar');
  const sidebar = document.querySelector('.sidebar');
  const userArea = document.getElementById('user-area');
  const toggle = document.getElementById('nav-toggle');
  if (!topbar || !sidebar) return;

  // The single compact mobile header keeps brand, search, notifications and
  // the menu button. Desktop controls stay in the topbar above 959px.
  if (!document.getElementById('mobile-brand')) {
    const brand = el('a', {
      class: 'mobile-brand',
      id: 'mobile-brand',
      href: 'dashboard.html',
      'aria-label': 'MediCore Clinical Platform',
    },
      el('span', { class: 'mobile-brand__mark', 'aria-hidden': 'true' },
        el('img', {
          src: '/assets/images/favicon.svg',
          alt: '',
          width: '26',
          height: '26',
        }),
      ),
      el('span', { class: 'mobile-brand__name', text: 'MediCore' }),
    );
    topbar.prepend(brand);
  }

  if (toggle && toggle.parentNode !== topbar) {
    clear(toggle);
    toggle.className = 'nav-toggle mobile-menu-button';
    toggle.setAttribute('aria-label', 'Menu');
    toggle.setAttribute('title', 'Menu');
    toggle.append(icon('menu', 'icon--sm'), el('span', { class: 'visually-hidden', text: 'Menu' }));
    topbar.append(toggle);
  }

  if (!document.getElementById('mobile-nav-close')) {
    const close = el('button', {
      class: 'nav-drawer-close',
      id: 'mobile-nav-close',
      type: 'button',
      'aria-label': 'Close menu',
      title: 'Close menu',
    }, icon('x', 'icon--sm'));
    const head = sidebar.querySelector('.sidebar__head');
    if (head) head.append(close);
    else sidebar.prepend(close);
  }

  if (!document.getElementById('mobile-nav-backdrop')) {
    const backdrop = el('button', {
      class: 'mobile-nav-backdrop',
      id: 'mobile-nav-backdrop',
      type: 'button',
      'aria-label': 'Close menu',
      hidden: true,
    });
    const shell = document.querySelector('.app-shell');
    if (shell) shell.append(backdrop);
    else document.body.append(backdrop);
  }

  let settings = sidebar.querySelector('.sidebar__settings');
  if (!settings) {
    settings = el('section', {
      class: 'sidebar__settings',
      id: 'mobile-settings',
      'aria-label': 'Profile & settings',
    },
      el('p', { class: 'sidebar__settings-title', text: 'Profile & settings' }),
      el('div', { class: 'sidebar__settings-row' },
        el('span', { class: 'sidebar__settings-label', text: 'Account' }),
        el('div', { class: 'sidebar__settings-slot', 'data-settings-slot': 'profile' }),
      ),
      el('div', { class: 'sidebar__settings-row' },
        el('span', { class: 'sidebar__settings-label', text: 'Language' }),
        el('div', { class: 'sidebar__settings-slot', 'data-settings-slot': 'language' }),
      ),
      el('div', { class: 'sidebar__settings-row' },
        el('span', { class: 'sidebar__settings-label', text: 'Theme' }),
        el('div', { class: 'sidebar__settings-slot', 'data-settings-slot': 'theme' }),
      ),
      el('div', { class: 'sidebar__settings-row sidebar__settings-row--logout' },
        el('div', { class: 'sidebar__settings-slot', 'data-settings-slot': 'logout' }),
      ),
    );
    const legal = sidebar.querySelector('.sidebar__legal');
    if (legal && typeof sidebar.insertBefore === 'function') sidebar.insertBefore(settings, legal);
    else sidebar.append(settings);
  }

  const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 959px)')
    : null;
  const moveTo = (parent, child) => {
    if (!parent || !child) return;
    if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
      child.parentNode.removeChild(child);
    }
    parent.append(child);
  };
  const sync = () => {
    if (!userArea) return;
    const mobile = Boolean(mq && mq.matches);
    const slot = (name) => settings.querySelector(`[data-settings-slot="${name}"]`);
    const language = sidebar.querySelector('.language-switcher') || userArea.querySelector('.language-switcher');
    const themeSwitcher = sidebar.querySelector('.theme-switcher') || userArea.querySelector('.theme-switcher');
    const chip = sidebar.querySelector('.user-chip') || userArea.querySelector('.user-chip');
    const logout = sidebar.querySelector('.user-logout') || userArea.querySelector('.user-logout');
    if (mobile) {
      if (chip) moveTo(slot('profile'), chip);
      else moveTo(slot('profile'), el('span', { class: 'sidebar__settings-empty', text: 'Not signed in' }));
      if (language) moveTo(slot('language'), language);
      if (themeSwitcher) moveTo(slot('theme'), themeSwitcher);
      if (logout) moveTo(slot('logout'), logout);
    } else {
      if (language) moveTo(userArea, language);
      if (themeSwitcher) moveTo(userArea, themeSwitcher);
      if (chip) moveTo(userArea, chip);
      if (logout) moveTo(userArea, logout);
    }
    sidebar.classList.toggle('has-settings', Boolean(language || themeSwitcher || logout));
  };
  sync();
  if (mq && typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', sync);
  } else if (mq && typeof mq.addListener === 'function') {
    mq.addListener(sync);
  }
  window.addEventListener('resize', sync);
}

let navDrawerController = null;

function setNavDrawerOpen(open, { restoreFocus = false } = {}) {
  if (navDrawerController) navDrawerController(open, { restoreFocus });
}

function wireNavToggle() {
  const toggle = document.getElementById('nav-toggle');
  const nav = document.getElementById('site-nav');
  if (!toggle || !nav) return;
  const sidebar = document.querySelector('.sidebar');
  const backdrop = document.getElementById('mobile-nav-backdrop');
  let overlay = null;
  const setOpen = (open, { restoreFocus = false } = {}) => {
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    nav.classList.toggle('is-open', open);
    if (sidebar) sidebar.classList.toggle('is-open', open);
    if (backdrop) backdrop.hidden = !open;
    if (document.body) document.body.classList.toggle('mobile-nav-open', open);
    if (!open && restoreFocus) {
      if (typeof toggle.focus === 'function') toggle.focus();
    }
  };
  const openDrawer = ({ focusFirstLink = true } = {}) => {
    if (toggle.getAttribute('aria-expanded') === 'true') return;
    setOpen(true);
    // Back closes the drawer first instead of leaving the page (LIFO).
    overlay = overlayHistory.pushOverlay(() => {
      overlay = null;
      setOpen(false);
    });
    if (focusFirstLink) {
      const firstLink = nav.querySelector('.site-nav__link');
      if (firstLink && typeof firstLink.focus === 'function' && window.matchMedia?.('(max-width: 959px)')?.matches) {
        firstLink.focus();
      }
    }
  };
  const closeDrawer = ({ restoreFocus = false } = {}) => {
    // UI close: consume the drawer's history entry (predictive back).
    if (overlay) {
      overlayHistory.releaseOverlay(overlay);
      overlay = null;
    }
    setOpen(false, { restoreFocus });
  };
  navDrawerController = setOpen;
  toggle.addEventListener('click', () => {
    if (toggle.getAttribute('aria-expanded') === 'true') closeDrawer();
    else openDrawer();
  });
  document.getElementById('mobile-nav-close')?.addEventListener('click', () => {
    closeDrawer({ restoreFocus: true });
  });
  backdrop?.addEventListener('click', () => {
    closeDrawer({ restoreFocus: true });
  });
  document.addEventListener('keydown', (event) => {
    if (event && event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      closeDrawer({ restoreFocus: true });
    }
  });

  wireMobileNavSwipe({ toggle, nav, sidebar, openDrawer });
}

// Edge-swipe to open the mobile navigation drawer. Only a touch press that
// starts in the reserved left gutter (see DESIGN.md "Safe triangle") and moves
// rightward opens the drawer; vertical scrolls, text fields and horizontal
// scrollers keep their own gestures. Touch uses Touch Events with a non-passive
// move listener so the page cannot start scrolling mid-swipe; mouse/pen use
// Pointer Events, and the drawer opens only after a clear horizontal gesture.
function wireMobileNavSwipe({ toggle, openDrawer }) {
  if (typeof document === 'undefined') return;
  const SWIPE_EDGE_PX = 32;
  const SWIPE_SLOP_PX = 8;
  const SWIPE_OPEN_PX = 48;
  const IGNORE_TARGET = [
    'input', 'textarea', 'select', 'option', '[contenteditable="true"]',
    '.table-scroll', '.outcome-chart-host', '.calendar-scroll', '.ai-md-table-scroll',
    '.ai-suggestions', '.ai-quick__suggestions', '.tabs', '[role="tablist"]', 'dialog',
  ].join(', ');
  let gesture = null;

  const isMobile = () => !(typeof window !== 'undefined' && typeof window.matchMedia === 'function')
    || window.matchMedia('(max-width: 959px)').matches;
  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';
  const hasOpenDialog = () => typeof document.querySelector === 'function'
    && Boolean(document.querySelector('dialog[open]'));
  const isIgnoredTarget = (target) => Boolean(
    target && typeof target.closest === 'function' && target.closest(IGNORE_TARGET)
  );

  const start = (clientX, clientY, target, source, pointerId = null) => {
    if (!isMobile() || isOpen() || hasOpenDialog() || isIgnoredTarget(target)) return;
    if (!Number.isFinite(clientX) || clientX > SWIPE_EDGE_PX) return;
    gesture = { startX: clientX, startY: clientY, axis: null, source, pointerId };
  };
  const horizontalIntent = (clientX, clientY) => {
    if (!gesture) return false;
    const dx = clientX - gesture.startX;
    const dy = clientY - gesture.startY;
    if (gesture.axis === 'horizontal') return true;
    if (gesture.axis === null && dx > SWIPE_SLOP_PX) {
      return Math.abs(dx) > Math.abs(dy);
    }
    return false;
  };
  const move = (clientX, clientY, source) => {
    if (!gesture || gesture.source !== source) return;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const dx = clientX - gesture.startX;
    const dy = clientY - gesture.startY;
    if (gesture.axis === null) {
      if (Math.abs(dx) < SWIPE_SLOP_PX && Math.abs(dy) < SWIPE_SLOP_PX) return;
      if (dx <= 0 || Math.abs(dy) >= Math.abs(dx)) {
        gesture = null;
        return;
      }
      gesture.axis = 'horizontal';
    }
    if (dx < SWIPE_OPEN_PX) return;
    gesture = null;
    openDrawer({ focusFirstLink: false });
  };
  const end = (source) => {
    if (gesture && gesture.source === source) gesture = null;
  };

  const onTouchStart = (event) => {
    const touch = event && event.touches && event.touches[0];
    if (!touch) return;
    start(touch.clientX, touch.clientY, event.target, 'touch');
  };
  const onTouchMove = (event) => {
    if (!gesture || gesture.source !== 'touch') return;
    const touch = event && event.touches && event.touches[0];
    if (!touch) return;
    if (horizontalIntent(touch.clientX, touch.clientY) && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    move(touch.clientX, touch.clientY, 'touch');
  };
  const onTouchEnd = (event) => {
    if (gesture && gesture.source === 'touch') {
      const touch = event && event.changedTouches && event.changedTouches[0];
      if (touch) move(touch.clientX, touch.clientY, 'touch');
    }
    end('touch');
  };
  const onTouchCancel = () => end('touch');

  const onPointerDown = (event) => {
    if (!event) return;
    const type = event.pointerType;
    if (type === 'touch') return; // handled by Touch Events (non-passive preventDefault)
    if (!type || (type !== 'mouse' && type !== 'pen')) return;
    if (type === 'mouse' && event.button !== 0) return;
    start(event.clientX, event.clientY, event.target, 'pointer', event.pointerId ?? null);
  };
  const matchesPointer = (event) => {
    if (!gesture || gesture.source !== 'pointer') return false;
    return gesture.pointerId === null || event.pointerId === undefined
      || event.pointerId === gesture.pointerId;
  };
  const onPointerMove = (event) => {
    if (!matchesPointer(event)) return;
    if (horizontalIntent(event.clientX, event.clientY) && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    move(event.clientX, event.clientY, 'pointer');
  };
  const onPointerUp = (event) => {
    if (!matchesPointer(event)) return;
    end('pointer');
  };

  document.addEventListener('touchstart', onTouchStart, { passive: true });
  document.addEventListener('touchmove', onTouchMove, { passive: false });
  document.addEventListener('touchend', onTouchEnd);
  document.addEventListener('touchcancel', onTouchCancel);
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('pointermove', onPointerMove);
  document.addEventListener('pointerup', onPointerUp);
  document.addEventListener('pointercancel', onPointerUp);
}

/**
 * Builds header nav + user area and wires the mobile nav toggle and footer
 * dialogs. `navItems` is [{ key, label, href }]; pass user = null when the
 * session could not be loaded.
 */
export function initChrome({ user = null, active = null, navItems = [], onLogout = null } = {}) {
  if (typeof document === 'undefined') return;
  wireFooterDialogs();
  applyCommandShortcutLabels();

  const navNode = document.getElementById('site-nav');
  if (navNode) renderNav(navNode, navItems, active);

  const userArea = document.getElementById('user-area');
  if (userArea) renderUserArea(userArea, user, onLogout);

  setupMobileChrome();
  wireNavToggle();

  // Hover/focus intent prefetch (prefetch.js): patient links/cards that exist
  // at chrome-init time warm the patient-detail data on intent; permission
  // gated (patient:read) and in-memory only.
  prefetch.wirePatientIntent(document, user);
  i18n.applyLanguage();
}
