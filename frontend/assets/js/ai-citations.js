// ---------------------------------------------------------------------------
// ai-citations.js — shared provenance presentation for AI answers and history.
//
// The API returns citations as authorized { type, id } references. Raw UUIDs
// are useful to the application but poor reading for a doctor, so this module
// renders a compact, collapsible "Records consulted" disclosure:
//   * groups references by record type,
//   * uses a human label only when the caller has authorized metadata for that
//     exact id (never invented),
//   * omits raw identifiers from visible text while keeping the internal id in
//     data attributes and authorized links,
//   * falls back to a neutral type label when no metadata is available.
//
// UI text is authored in English and translated by the shared i18n observer,
// including the count-bearing disclosure summary (see i18n.js PATTERNS).
// Clinical names, values, dates and units are marked data-no-i18n so switching
// the interface language never rewrites record content.
// ---------------------------------------------------------------------------

import { localizeClinicalText } from './clinical-i18n.js?v=20261210b';
import * as ui from './ui.js';

const TYPE_LABEL = {
  patient: 'Patient record',
  encounter: 'Encounter',
  clinical_note: 'Clinical note',
  lab_result: 'Laboratory result',
  prescription: 'Prescription',
};

const GROUP_LABEL = {
  patient: 'Patient records',
  encounter: 'Encounters',
  clinical_note: 'Clinical notes',
  lab_result: 'Laboratory results',
  prescription: 'Prescriptions',
};

const GROUP_ORDER = ['patient', 'encounter', 'clinical_note', 'lab_result', 'prescription'];
const TYPE_TAB = {
  encounter: 'tab-encounters',
  clinical_note: 'tab-encounters',
  lab_result: 'tab-labs',
  prescription: 'tab-prescriptions',
};
const FALLBACK_LABEL = 'Record reference';
const OTHER_GROUP = 'Other records';

function citationType(citation) {
  if (!citation || typeof citation !== 'object') return '';
  const raw = citation.type || citation.resource_type || citation.kind;
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function citationId(citation) {
  if (!citation || typeof citation !== 'object') return '';
  const raw = citation.id || citation.resource_id || citation.record_id;
  return raw === undefined || raw === null ? '' : String(raw);
}

function metadataFor(metadata, id) {
  if (!metadata || !id) return null;
  if (typeof metadata.get === 'function') return metadata.get(id) || null;
  return metadata[id] || null;
}

function metadataLabel(metadata) {
  if (!metadata || typeof metadata !== 'object') return '';
  return String(metadata.label || metadata.title || metadata.name || '').trim();
}

function metadataDetail(metadata) {
  if (!metadata || typeof metadata !== 'object') return '';
  return String(metadata.detail || metadata.context || '').trim();
}

function inferredPatientId(citations) {
  const ids = new Set();
  for (const citation of citations || []) {
    if (citationType(citation) === 'patient') {
      const id = citationId(citation);
      if (id) ids.add(id);
    }
  }
  return ids.size === 1 ? [...ids][0] : '';
}

function citationHref(type, id, { patientId = '', onPatientPage = false } = {}) {
  if (!id) return null;
  if (type === 'patient') {
    return onPatientPage ? '#patient-heading' : `patient.html?id=${encodeURIComponent(id)}`;
  }
  const tab = TYPE_TAB[type];
  if (!tab || !patientId) return null;
  return onPatientPage
    ? `#${tab}`
    : `patient.html?id=${encodeURIComponent(patientId)}#${tab}`;
}

function labelNode(type, metaLabel, href, { typeId, recordId, patientTab }) {
  const tag = href ? 'a' : 'span';
  const node = ui.el(tag, {
    class: 'ai-record__label',
    href: href || undefined,
    'data-ai-record-type': typeId || undefined,
    'data-ai-record-id': recordId || undefined,
    'data-patient-tab': patientTab || undefined,
  });
  node.append(ui.el('span', {
    class: 'ai-record__type',
    text: TYPE_LABEL[type] || FALLBACK_LABEL,
  }));
  if (metaLabel) {
    node.append(ui.el('span', {
      class: 'ai-record__name',
      text: ` \u2014 ${metaLabel}`,
      'data-no-i18n': '',
    }));
  }
  return node;
}

/**
 * Collapsible grouped record list.
 *
 * @param {Array<object>} citations authorized { type, id } references
 * @param {object} options
 * @param {Map|object} options.metadata authorized id -> { label, detail }
 * @param {string} options.patientId current patient for tab links
 * @param {boolean} options.onPatientPage use same-page tab hashes
 * @param {boolean} options.open initial disclosure state
 */
export function recordsBlock(citations, options = {}) {
  const list = Array.isArray(citations) ? citations : [];
  const patientId = options.patientId || inferredPatientId(list);
  const seen = new Set();
  const items = [];

  for (const citation of list) {
    const type = citationType(citation);
    const id = citationId(citation);
    const meta = metadataFor(options.metadata, id);
    const metaLabel = localizeClinicalText(
      metadataLabel(meta) || String(citation.label || '').trim(),
    );
    const detail = localizeClinicalText(
      metadataDetail(meta) || String(citation.detail || '').trim(),
    );
    if (!type && !id && !metaLabel) continue;
    const key = `${type}|${id || metaLabel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      type,
      id,
      metaLabel,
      detail,
      href: citationHref(type, id, {
        patientId,
        onPatientPage: Boolean(options.onPatientPage),
      }),
      patientTab: options.onPatientPage && TYPE_TAB[type] ? TYPE_TAB[type] : '',
    });
  }

  if (items.length === 0) return null;

  const groups = new Map();
  for (const item of items) {
    const key = GROUP_LABEL[item.type] ? item.type : 'other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const details = ui.el('details', { class: 'ai-records' });
  if (options.open === true) {
    details.setAttribute('open', '');
    details.open = true;
  }
  // Native disclosure does not scroll itself into view. When a doctor opens a
  // long record list near the bottom of the transcript, follow it just enough
  // to reveal the body without yanking the whole page to the top.
  if (typeof details.addEventListener === 'function') {
    let initialOpen = options.open === true;
    details.addEventListener('toggle', () => {
      if (!details.open || typeof details.scrollIntoView !== 'function') return;
      // Connecting an already-open disclosure can emit a toggle event; it is
      // not a user action and must never pull the transcript to the bottom.
      if (initialOpen) {
        initialOpen = false;
        return;
      }
      const run = () => details.scrollIntoView({
        block: 'nearest',
        behavior: (typeof globalThis.matchMedia === 'function'
          && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches)
          ? 'auto'
          : 'smooth',
      });
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else setTimeout(run, 0);
    });
  }

  const count = items.length;
  details.append(ui.el('summary', { class: 'ai-records__summary' },
    ui.el('span', {
      class: 'ai-records__summary-label',
      text: count === 1
        ? 'Records consulted \u00b7 1 record'
        : `Records consulted \u00b7 ${count} records`,
    }),
  ));

  const body = ui.el('div', { class: 'ai-records__body' });
  for (const key of [...GROUP_ORDER, 'other']) {
    const group = groups.get(key);
    if (!group || group.length === 0) continue;
    body.append(ui.el('section', { class: 'ai-records__group' },
      ui.el('h4', { class: 'ai-records__group-title', text: GROUP_LABEL[key] || OTHER_GROUP }),
      ui.el('ul', { class: 'ai-records__list' }, group.map((item) => {
        const row = ui.el('li', {
          class: 'ai-record',
          'data-ai-record-type': item.type || undefined,
          'data-ai-record-id': item.id || undefined,
        });
        row.append(labelNode(item.type, item.metaLabel, item.href, {
          typeId: item.type,
          recordId: item.id,
          patientTab: item.patientTab,
        }));
        if (item.detail) {
          row.append(ui.el('span', {
            class: 'ai-record__detail',
            text: item.detail,
            'data-no-i18n': '',
          }));
        }
        return row;
      })),
    ));
  }
  details.append(body);
  return details;
}

/** The tool names behind an answer, kept visually separate from record rows. */
export function sourcesBlock(tools) {
  const list = Array.isArray(tools) ? tools.map(String).filter(Boolean) : [];
  if (list.length === 0) return null;
  return ui.el('div', { class: 'ai-sources' },
    ui.el('p', { class: 'field-hint', text: 'Sources consulted' }),
    ui.el('ul', { class: 'chip-list' },
      list.map((tool) => ui.el('li', {
        class: 'chip ai-sources__tool',
        text: tool,
        'data-no-i18n': '',
      })),
    ),
  );
}

export const citationTypeLabels = TYPE_LABEL;
export { citationId, citationType };
