// ---------------------------------------------------------------------------
// patient.html page module — one patient: demographics, summary
// (encounters, problems, latest labs, active meds), lab results, prescriptions,
// and the AI assistant panel.
// Endpoints (docs/API.md):
//   GET /api/v1/patients/{id}                -> demographics
//   GET /api/v1/patients/{id}/summary        -> patient summary
//   GET /api/v1/patients/{id}/labs           -> Page of lab results
//   GET /api/v1/patients/{id}/prescriptions  -> Page of prescriptions
//   POST /api/v1/ai/ask                      -> AI answer (optional)
//   GET /api/v1/ai/conversations             -> own history, filtered by patient
// Every section has its own loading, empty, and error state; missing records
// are friendly empty states, not errors.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import { appointmentTypeLabel } from './appointment-types.js';
import * as aiCitations from './ai-citations.js?v=20261203g';
import * as aiHistory from './ai-history.js?v=20261203g';
import * as aiJobs from './ai-jobs.js';
import * as auth from './auth.js';
import * as cache from './cache.js';
import * as commandMenu from './command-menu.js?v=20261109j';
import { localizeClinicalAnswer, localizeClinicalText } from './clinical-i18n.js?v=20261210b';
import * as i18n from './i18n.js';
import * as markdown from './markdown.js?v=20261203g';
import * as prefetch from './prefetch.js';
import * as toast from './toast.js';
import * as ui from './ui.js';
import { createVoiceInput, formatDuration } from './voice-input.js?v=20261203b';
import { transcribeViaJob } from './voice-job.js';

const PAGE_SIZE = 20;

const state = {
  patientId: null,
  user: null,
  patient: null,
  summary: null,
  aiTurns: [],
  aiPendingJobs: [],
  aiStopped: [],
  stoppingAiJobs: false,
  followUpsPage: null,
  labsById: new Map(),
  prescriptionsById: new Map(),
  encountersById: new Map(),
  labsOffset: 0,
  labsFilters: { abnormalOnly: false, fromDate: '', toDate: '' },
  timelinePage: null,
  timelineOffset: 0,
  timelineLoadSeq: 0,
  timelineFilters: { type: '', from: '', to: '' },
  prescriptionsOffset: 0,
  labsTotal: 0,
  prescriptionsTotal: 0,
  labsPage: null,
  prescriptionsPage: null,
  labTrendsPayload: null,
  outcomesPayload: null,
};

// Authorized citation metadata resolved from records this page already loaded.
// It is deliberately in-memory only: no clinical content goes to web storage.
const citationMetadata = new Map();

function rememberCitation(type, id, label, detail = '') {
  const key = id == null ? '' : String(id);
  if (!key) return;
  const current = citationMetadata.get(key);
  if (!current || (!current.label && label) || (!current.detail && detail)) {
    citationMetadata.set(key, { type, label: label || '', detail: detail || '' });
  }
}

function rememberPatientCitation(patient) {
  if (!patient || typeof patient !== 'object') return;
  const name = patientName(patient);
  const mrn = firstValue(patient, ['mrn', 'medical_record_number', 'record_number']);
  rememberCitation(
    'patient',
    firstValue(patient, ['id']) || state.patientId,
    name,
    mrn && mrn !== 'Not recorded' ? `MRN ${mrn}` : '',
  );
}

function rebuildCitationMetadata() {
  citationMetadata.clear();
  if (state.patient) rememberPatientCitation(state.patient);
  if (state.summary) rememberSummaryCitations(state.summary);
  for (const lab of state.labsById.values()) rememberLabCitation(lab);
  for (const prescription of state.prescriptionsById.values()) rememberPrescriptionCitation(prescription);
  for (const encounter of state.encountersById.values()) rememberEncounterCitation(encounter);
}

function fmtCitationDate(value) {
  return ui.formatDate(value) || '';
}

function rememberEncounterCitation(encounter) {
  if (!encounter || typeof encounter !== 'object') return;
  const id = firstValue(encounter, ['id', 'encounter_id']);
  const when = fmtCitationDate(firstValue(encounter, ['occurred_at', 'date', 'started_at']));
  const kind = firstValue(encounter, ['encounter_type', 'type']) || '';
  rememberCitation('encounter', id, when, kind);
}

function rememberLabCitation(entry) {
  if (!entry || typeof entry !== 'object') return;
  const lab = normalizeLab(entry);
  const id = firstValue(entry, ['id', 'lab_result_id']);
  const value = lab.value == null || lab.value === ''
    ? ''
    : `${lab.value}${lab.unit ? ` ${lab.unit}` : ''}`;
  const when = fmtCitationDate(lab.collected);
  rememberCitation(
    'lab_result',
    id,
    lab.name,
    [value, when].filter(Boolean).join(' \u00b7 '),
  );
}

function rememberPrescriptionCitation(entry) {
  if (!entry || typeof entry !== 'object') return;
  const rx = normalizePrescription(entry);
  const id = firstValue(entry, ['id', 'prescription_id']);
  const detail = [rx.dose, rx.frequency].filter(Boolean).join(' \u00b7 ');
  rememberCitation('prescription', id, rx.medication, detail);
}

function rememberSummaryCitations(summary) {
  if (!summary || typeof summary !== 'object') return;
  const encounters = asList(firstValue(summary, ['encounters']));
  for (const encounter of encounters) rememberEncounterCitation(encounter);
  rememberEncounterCitation(firstValue(summary, ['last_visit']));
  for (const lab of asList(firstValue(summary, ['latest_labs', 'latestLabs', 'labs']))) {
    rememberLabCitation(lab);
  }
  for (const rx of asList(firstValue(summary, ['active_prescriptions', 'active_medications', 'active_meds', 'medications']))) {
    rememberPrescriptionCitation(rx);
  }
}

// Hidden tab data is loaded on first activation, not during the initial page
// waterfall. The Summary tab already has its data; Labs/Prescriptions/AI
// history only cost a request when the clinician actually opens them.
const tabDataState = {
  labs: false,
  prescriptions: false,
  outcomes: false,
  followups: false,
  timeline: false,
  aiHistory: null, // Promise | null
};

// Graphify is only needed by the Labs tab. Loading it on demand keeps the
// default Summary view from paying for the 23 KB chart module up front.
let graphifyModule = null;
async function loadGraphify() {
  if (!graphifyModule) graphifyModule = await import('./graphify.js');
  return graphifyModule;
}

/* --------------------------------------------------------- normalization */
// The frozen contract fixes the envelope and pagination shapes but not every
// clinical field name; these helpers accept the documented names and common
// alternates so the page degrades gracefully instead of rendering "undefined".

function firstValue(source, keys) {
  for (const key of keys) {
    const value = source ? source[key] : null;
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
}

function patientName(patient) {
  return (
    firstValue(patient, ['display_name', 'name', 'full_name']) ||
    [patient.first_name, patient.last_name].filter(Boolean).join(' ') ||
    'Patient'
  );
}

function normalizeLab(lab) {
  const range = firstValue(lab, ['reference_range', 'reference', 'range']);
  let rangeText = null;
  if (typeof range === 'string') rangeText = range;
  else if (range && typeof range === 'object') {
    const low = firstValue(range, ['low', 'min', 'lower']);
    const high = firstValue(range, ['high', 'max', 'upper']);
    if (low != null && high != null) rangeText = `${low}\u2013${high}`;
    else rangeText = firstValue(range, ['text', 'display']);
  }
  if (rangeText == null) {
    // Backend schema shape: top-level ref_low / ref_high (docs/API.md payloads).
    const low = firstValue(lab, ['ref_low', 'low']);
    const high = firstValue(lab, ['ref_high', 'high']);
    if (low != null && high != null) rangeText = `${low}\u2013${high}`;
    else if (low != null || high != null) rangeText = String(low != null ? low : high);
  }
  return {
    name: localizeClinicalText(
      firstValue(lab, ['test_name', 'name', 'test', 'test_code', 'code']) || 'Unnamed test',
    ),
    value: firstValue(lab, ['value_num', 'value_text', 'value', 'result', 'result_value']),
    unit: firstValue(lab, ['unit', 'units', 'uom']),
    range: rangeText,
    status: firstValue(lab, ['status', 'flag', 'interpretation']),
    collected: firstValue(lab, ['collected_at', 'collected_date', 'collected', 'resulted_at', 'resulted_date']),
    flag: firstValue(lab, ['flag']),
    previousValue: firstValue(lab, ['previous_value_num']),
    previousCollected: firstValue(lab, ['previous_collected_at']),
    changeAbs: firstValue(lab, ['change_abs']),
    changePct: firstValue(lab, ['change_pct']),
  };
}

function normalizePrescription(rx) {
  const dose = firstValue(rx, ['dose_amount', 'dose', 'dose_value', 'strength']);
  const doseUnit = firstValue(rx, ['dose_unit', 'unit', 'strength_unit']);
  return {
    medication: localizeClinicalText(
      firstValue(rx, ['medication_name', 'medication', 'name', 'drug_name']) || 'Unnamed medication',
    ),
    dose: dose != null ? `${dose}${doseUnit ? ` ${doseUnit}` : ''}` : null,
    route: localizeClinicalText(firstValue(rx, ['route', 'route_name'])),
    frequency: localizeClinicalText(firstValue(rx, ['frequency', 'schedule', 'frequency_name'])),
    status: firstValue(rx, ['status']),
    startDate: firstValue(rx, ['start_date', 'start', 'started_at', 'prescribed_at']),
    endDate: firstValue(rx, ['end_date', 'end', 'ended_at', 'stopped_at']),
  };
}

const STATUS_LABELS = {
  active: 'Active',
  resolved: 'Resolved',
  ruled_out: 'Ruled out',
  'ruled out': 'Ruled out',
  completed: 'Completed',
  stopped: 'Stopped',
  cancelled: 'Cancelled',
  canceled: 'Cancelled',
  final: 'Final',
  preliminary: 'Preliminary',
  pending: 'Pending',
  normal: 'Normal',
  abnormal: 'Abnormal',
  high: 'High',
  low: 'Low',
  due: 'Due',
  booked: 'Booked',
  unknown: 'Unknown',
};

function statusBadge(status) {
  const raw = typeof status === 'string' && status.trim() !== '' ? status.trim() : null;
  if (!raw) return ui.el('span', { class: 'badge badge--neutral', text: 'Not recorded' });
  const normalized = raw.toLowerCase();
  const text = STATUS_LABELS[normalized] || raw;
  let variant = 'neutral';
  if (['normal', 'active', 'completed', 'ok', 'final'].includes(normalized)) variant = 'ok';
  else if (['high', 'low', 'abnormal', 'critical', 'stopped', 'cancelled', 'canceled'].includes(normalized)) variant = 'alert';
  else if (['pending', 'in_progress', 'draft', 'on_hold', 'due'].includes(normalized)) variant = 'warn';
  else if (normalized === 'booked') variant = 'info';
  return ui.el('span', { class: `badge badge--${variant}`, text });
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

/** Label for an active-medication entry (string or prescription object). */
function medLabel(entry) {
  if (entry && typeof entry === 'object') {
    const name = firstValue(entry, ['medication_name', 'medication', 'name', 'drug_name']);
    if (name) {
      const rx = normalizePrescription(entry);
      const localizedName = rx.medication || name;
      return rx.dose
        ? `${localizedName} (${rx.dose}${rx.route ? `, ${rx.route}` : ''})`
        : localizedName;
    }
  }
  return listItemLabel(entry);
}

function listItemLabel(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') {
    return (
      firstValue(entry, ['name', 'display', 'text', 'description', 'label']) ||
      firstValue(entry, ['code']) ||
      JSON.stringify(entry)
        .replace(/[{}"]/g, '')
        .replace(/,/g, ', ')
    );
  }
  return entry == null ? '' : String(entry);
}

function diagnosisStatusLabel(status) {
  const labels = {
    active: 'Active',
    resolved: 'Resolved',
    ruled_out: 'Ruled out',
  };
  return labels[status] || 'Unknown';
}

function diagnosisDescription(entry) {
  if (i18n.getLanguage() === 'en') {
    return firstValue(entry, ['code_description_en', 'code_description']);
  }
  return firstValue(entry, ['code_description', 'code_description_en']);
}

function renderDiagnosisItem(entry, canWrite) {
  const id = firstValue(entry, ['id']);
  const code = firstValue(entry, ['code']);
  const codeStatus = firstValue(entry, ['code_status']) || (code ? 'unknown' : 'missing');
  const description = diagnosisDescription(entry);
  const review = Boolean(code && codeStatus !== 'confirmed');
  const name = localizeClinicalText(firstValue(entry, ['name', 'display_name']) || 'Unnamed diagnosis');
  const status = firstValue(entry, ['status']) || 'active';
  return ui.el('li', { class: 'diagnosis-item' },
    ui.el('div', { class: 'diagnosis-item__body' },
      ui.el('p', { class: 'diagnosis-item__name', text: name }),
      ui.el('p', { class: 'diagnosis-item__code' },
        ui.el('span', { class: 'mono', text: code || 'ICD-10 code: Not assigned/confirmed' }),
        description
          ? ui.el('span', { class: 'diagnosis-item__description', text: description })
          : null,
      ),
      review
        ? ui.el('p', {
            class: 'field-hint',
            text: 'Review required: code is not active in the configured catalogue.',
          })
        : null,
    ),
    ui.el('div', { class: 'diagnosis-item__side' },
      statusBadge(diagnosisStatusLabel(status)),
      canWrite && id
        ? ui.el('button', {
            class: 'btn btn-secondary btn-sm',
            type: 'button',
            onClick: () => openIcd10Dialog(entry),
          }, code ? 'Change ICD-10 code' : 'Assign ICD-10 code')
        : null,
    ),
  );
}

function openIcd10Dialog(diagnosis) {
  const diagnosisId = firstValue(diagnosis, ['id']);
  if (!diagnosisId) return;
  const currentCode = firstValue(diagnosis, ['code']);
  const currentDescription = diagnosisDescription(diagnosis);
  let selected = null;
  let timer = null;
  let closeDialog = () => {};

  const searchInput = ui.el('input', {
    id: 'icd10-search-input',
    type: 'search',
    placeholder: 'Search by ICD-10 code or diagnosis name',
    autocomplete: 'off',
  });
  const searchStatus = ui.el('p', {
    class: 'field-hint',
    role: 'status',
    'aria-live': 'polite',
    text: 'Type at least 2 characters.',
  });
  const results = ui.el('div', {
    class: 'icd10-results',
    role: 'listbox',
    'aria-label': 'ICD-10 search results',
  });
  const selectedPreview = ui.el('p', {
    class: 'icd10-selected',
    text: currentCode
      ? `${currentCode}${currentDescription ? ` \u2014 ${currentDescription}` : ''}`
      : 'No code selected.',
  });
  const current = ui.el('p', {
    class: 'text-muted',
    text: currentCode
      ? `${i18n.t('Current code')}: ${currentCode}`
      : i18n.t('Current code: Not assigned/confirmed'),
  });

  const confirmButton = ui.el('button', {
    class: 'btn btn-primary',
    type: 'button',
    disabled: true,
    onClick: () => {
      if (selected) save(selected.code);
    },
  }, 'Confirm code');
  const clearButton = currentCode
    ? ui.el('button', {
        class: 'btn btn-ghost',
        type: 'button',
        onClick: () => save(null),
      }, 'Clear code')
    : null;
  const cancelButton = ui.el('button', {
    class: 'btn btn-secondary',
    type: 'button',
    onClick: () => closeDialog(),
  }, 'Cancel');

  async function save(code) {
    confirmButton.disabled = true;
    if (clearButton) clearButton.disabled = true;
    searchStatus.textContent = i18n.t('Saving…');
    try {
      await api.patch(
        `/patients/${encodeURIComponent(state.patientId)}/diagnoses/${encodeURIComponent(diagnosisId)}`,
        { code },
      );
      const summaryFragment = `/patients/${encodeURIComponent(state.patientId)}/summary`;
      cache.invalidate(summaryFragment);
      cache.invalidate(`/patients/${encodeURIComponent(state.patientId)}/diagnoses`);
      closeDialog();
      loadSummary();
      toast.showToast({
        message: code ? i18n.t('ICD-10 code assigned.') : i18n.t('ICD-10 code cleared.'),
        tone: 'success',
      });
    } catch (error) {
      searchStatus.textContent = api.describeApiError(error).message;
      confirmButton.disabled = !selected;
      if (clearButton) clearButton.disabled = false;
    }
  }

  function select(entry, button) {
    selected = entry;
    for (const node of results.querySelectorAll('.icd10-result')) {
      const active = node === button;
      node.classList.toggle('is-selected', active);
      node.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    const name = i18n.getLanguage() === 'en'
      ? (entry.name_en || entry.name_bg)
      : entry.name_bg;
    selectedPreview.textContent = `${entry.code} \u2014 ${name}`;
    confirmButton.disabled = entry.status !== 'active';
  }

  function renderResults(items) {
    ui.clear(results);
    if (items.length === 0) {
      searchStatus.textContent = i18n.t('No matching ICD-10 codes.');
      return;
    }
    searchStatus.textContent = items.length === 1
      ? i18n.t('1 result.')
      : i18n.t('{count} results.', { count: items.length });
    for (const entry of items) {
      const name = i18n.getLanguage() === 'en'
        ? (entry.name_en || entry.name_bg)
        : entry.name_bg;
      const button = ui.el('button', {
        type: 'button',
        class: 'icd10-result',
        'aria-pressed': 'false',
        disabled: entry.status !== 'active',
        onClick: () => select(entry, button),
      },
        ui.el('span', { class: 'icd10-result__code mono', text: entry.code }),
        ui.el('span', { class: 'icd10-result__name', text: name }),
        entry.status !== 'active'
          ? ui.el('span', { class: 'badge badge--warn', text: 'Review required' })
          : null,
      );
      results.append(button);
    }
  }

  async function runSearch() {
    const q = searchInput.value.trim();
    if (q.length < 2) {
      ui.clear(results);
      searchStatus.textContent = i18n.t('Type at least 2 characters.');
      return;
    }
    searchStatus.textContent = i18n.t('Searching…');
    try {
      const response = await api.get('/icd10/search', { q, limit: 20 });
      renderResults(Array.isArray(response.items) ? response.items : []);
    } catch (error) {
      ui.clear(results);
      searchStatus.textContent = api.describeApiError(error).message;
    }
  }

  searchInput.addEventListener('input', () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(runSearch, 250);
  });

  const handle = ui.openDialog({
    title: 'Assign ICD-10 code',
    bodyNodes: [
      ui.el('p', {}, ui.el('strong', { text: localizeClinicalText(firstValue(diagnosis, ['name']) || 'Diagnosis') })),
      current,
      ui.el('div', { class: 'field' },
        ui.el('label', { for: 'icd10-search-input', text: 'ICD-10 code' }),
        searchInput,
      ),
      searchStatus,
      results,
      selectedPreview,
    ],
    actionNodes: [cancelButton, clearButton, confirmButton],
    onClose: () => {
      if (timer) clearTimeout(timer);
    },
  });
  closeDialog = handle.close;
  searchInput.value = currentCode || firstValue(diagnosis, ['name']) || '';
  if (searchInput.value.trim().length >= 2) runSearch();
}

/* ------------------------------------------------------------- sections */

// Runs one section load: heart loader (via the hero placeholder contract for
// hero regions) -> data -> renderer, or a friendly error panel with retry.
// Renderers own their empty states. GET responses are cached in memory
// (cache.js): revisiting a section renders the cached copy instantly and
// revalidates in the background, re-rendering only on change.
function loadSection(container, key, fetcher, render, { loadingLabel = 'Loading', onError = null, blurVariant = null } = {}) {
  const surfaceError = (error) => {
    ui.renderErrorState(container, error, {
      describe: api.describeApiError,
      onRetry: attempt,
      headingTag: 'h3',
    });
    if (typeof onError === 'function') onError(error);
  };
  const attempt = () => {
    if (!cache.peek(key)) {
      if (blurVariant) {
        ui.renderBlurPlaceholder(container, { label: loadingLabel, variant: blurVariant });
      } else {
        ui.renderLoading(container, { label: loadingLabel, rows: 3 });
      }
    }
    cache.swr(key, fetcher, {
      onData: (data) => {
        // Renderers may load a non-critical module on demand (e.g. Graphify on
        // the Labs tab). Await the promise before declaring the region ready.
        const rendered = render(data);
        if (rendered && typeof rendered.then === 'function') {
          rendered.then(
            () => {
              if (blurVariant) ui.markBlurReady(container);
            },
            surfaceError,
          );
          return;
        }
        if (blurVariant) ui.markBlurReady(container);
      },
      onError: surfaceError,
      onRevalidating: (on) => ui.setSyncIndicator(container, on),
    });
  };
  attempt();
}

/** Clipboard copy control with an accessible, honest fallback message. */
function copyValueButton(value, label, feedbackText) {
  const feedback = ui.el('p', {
    class: 'copy-feedback',
    role: 'status',
    'aria-live': 'polite',
    text: '',
  });
  const button = ui.el('button', {
    class: 'btn btn-secondary btn-sm hit-slop',
    type: 'button',
    onClick: async () => {
      const nav = typeof navigator !== 'undefined' ? navigator : null;
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
        try {
          await nav.clipboard.writeText(value);
          feedback.textContent = feedbackText;
          return;
        } catch {
          // Clipboard denied or unavailable: fall through to manual copy.
        }
      }
      feedback.textContent =
        'Automatic copy is unavailable here. Select the value and copy it manually.';
    },
  }, ui.icon('copy', 'icon--sm'), label);
  return { button, feedback };
}

function renderDemographics(patient) {
  const region = document.getElementById('demographics-region');
  ui.clear(region);

  const name = patientName(patient);
  const birth = ui.formatDate(firstValue(patient, ['birth_date', 'date_of_birth', 'dob']));
  const sex = firstValue(patient, ['sex', 'gender']);
  const mrn =
    firstValue(patient, ['mrn', 'medical_record_number', 'record_number']) || 'Not recorded';

  const avatarNode = document.getElementById('patient-avatar');
  if (avatarNode) avatarNode.textContent = ui.initials(name);

  const metaNodes = ui.patientMetaNodes(birth, sex, {
    fallback: 'Date of birth not recorded',
  });

  const copy = copyValueButton(mrn, 'Copy MRN', 'MRN copied to the clipboard.');
  region.append(
    ui.el('div', { class: 'patient-header__meta' },
      ui.el('span', { class: 'mono', text: `MRN: ${mrn}` }),
      copy.button,
    ),
    copy.feedback,
    ui.el('p', { class: 'patient-header__line' }, ...metaNodes),
  );

  const heading = document.getElementById('patient-heading');
  if (heading) {
    // Long compound names (e.g. "Александър-Константин
    // Димитров-Стоянов") wrap cleanly at phone widths and 200% zoom.
    heading.classList.add('text-break');
    heading.textContent = name;
  }

  state.patient = patient;
  rememberPatientCitation(patient);

  const aiContext = document.getElementById('ai-patient-context');
  if (aiContext) {
    ui.clear(aiContext);
    aiContext.append(
      ui.el('span', { class: 'ai-patient-context__label', text: 'About:' }),
      document.createTextNode(' '),
      ui.el('span', { class: 'ai-patient-context__name', text: name, 'data-no-i18n': '' }),
      mrn !== 'Not recorded' ? document.createTextNode(' ') : null,
      mrn !== 'Not recorded'
        ? ui.el('span', { class: 'ai-patient-context__mrn', text: `\u00b7 MRN ${mrn}`, 'data-no-i18n': '' })
        : null,
    );
  }
}

function displayValue(value, suffix = '') {
  if (value === null || value === undefined || value === '') return 'Not recorded';
  return `${value}${suffix}`;
}

function responseTrendLabel(trend) {
  switch (trend) {
    case 'improved': return 'Improved';
    case 'worsened': return 'Worsened';
    case 'stable': return 'Stable';
    case 'monitor': return 'Monitoring';
    default: return 'Awaiting data';
  }
}

function responseTrendTone(trend) {
  if (trend === 'improved') return 'ok';
  if (trend === 'worsened') return 'alert';
  if (trend === 'monitor') return 'warn';
  return 'neutral';
}

function responseSummaryText(response) {
  const baseline = response && response.baseline ? response.baseline.value : null;
  const current = response && response.current ? response.current.value : null;
  const metric = firstValue(response, ['metric_name', 'metric_code']);
  return `${metric || 'Lab'}: ${displayValue(baseline)} → ${displayValue(current)}${response && response.unit ? ` ${response.unit}` : ''}`;
}

function vitalsSummaryNode(vitals) {
  const value = vitals || {};
  const items = [
    ['Weight', value.weight_kg, value.weight_kg ? ' kg' : ''],
    ['BP', value.systolic_bp != null && value.diastolic_bp != null
      ? `${value.systolic_bp}/${value.diastolic_bp}`
      : null, ' mmHg'],
    ['Heart rate', value.heart_rate, ' bpm'],
    ['SpO₂', value.oxygen_saturation, '%'],
  ].filter(([, raw]) => raw !== null && raw !== undefined && raw !== '');
  if (items.length === 0) return ui.el('p', { class: 'text-muted', text: 'No vitals recorded.' });
  return ui.el('dl', { class: 'outcome-vitals' }, items.flatMap(([label, raw, suffix]) => [
    ui.el('dt', { text: label }),
    ui.el('dd', { text: displayValue(raw, suffix) }),
  ]));
}

function responseListNode(responses, { compact = true } = {}) {
  const rows = asList(responses);
  if (rows.length === 0) {
    return ui.el('p', { class: 'text-muted', text: 'No comparable before/after values recorded.' });
  }
  return ui.el('div', { class: 'outcome-response-list' }, rows.map((response) => {
    const trend = firstValue(response, ['trend']) || 'insufficient_data';
    return ui.el('div', { class: `outcome-response${compact ? ' outcome-response--compact' : ''}` },
      ui.el('div', { class: 'outcome-response__head' },
        ui.el('strong', { text: localizeClinicalText(firstValue(response, ['medication']) || 'Medication') }),
        ui.el('span', { class: `badge badge--${responseTrendTone(trend)}`, text: responseTrendLabel(trend) }),
      ),
      ui.el('p', { class: 'outcome-response__values', text: responseSummaryText(response) }),
      !compact && response.started_on
        ? ui.el('p', { class: 'field-hint', text: `Started ${ui.displayDate(response.started_on)}` })
        : null,
    );
  }));
}

function renderSummary(summary) {
  const region = document.getElementById('summary-region');
  ui.clear(region);
  state.summary = summary;
  rememberSummaryCitations(summary);

  const encounters = asList(firstValue(summary, ['encounters']) || summary.encounters);
  const problems = asList(firstValue(summary, ['active_problems', 'problems']));
  const diagnoses = asList(summary.diagnoses);
  const latestLabs = asList(
    firstValue(summary, ['latest_labs', 'latestLabs', 'labs']) || summary.latest_labs
  );
  const activeMeds = asList(
    firstValue(summary, ['active_prescriptions', 'active_medications', 'active_meds', 'medications']) ||
      summary.active_medications
  );
  const lastVisit = firstValue(summary, ['last_visit']);
  const vitals = firstValue(summary, ['vitals']);
  const responses = asList(firstValue(summary, ['medication_responses']));
  const visitCount = Number.isFinite(Number(summary.visit_count)) ? Number(summary.visit_count) : encounters.length;

  const block = (title, contentNode) =>
    ui.el('section', { class: 'summary-block', 'aria-label': title },
      ui.el('h3', { class: 'summary-block__title', text: title }),
      contentNode,
    );

  const canWriteDiagnosis = auth.hasPermission(state.user, 'patient:write');
  const diagnosisEntries = diagnoses.length > 0 ? diagnoses : problems;
  const diagnosesNode = diagnosisEntries.length > 0
    ? ui.el('ul', { class: 'diagnosis-list' },
        diagnosisEntries.map((entry) => renderDiagnosisItem(entry, canWriteDiagnosis)))
    : ui.el('p', { class: 'text-muted', text: 'No diagnoses recorded.' });

  const labsNode = latestLabs.length > 0
    ? ui.el('ul', { class: 'compact-list' }, latestLabs.map((entry) => {
        const lab = normalizeLab(entry);
        return ui.el('li', {
          text: `${lab.name}: ${lab.value != null ? lab.value : 'value not recorded'}${lab.unit ? ` ${lab.unit}` : ''}${lab.collected ? ` (${ui.displayDate(lab.collected)})` : ''}`,
        });
      }))
    : ui.el('p', { class: 'text-muted', text: 'No lab results recorded.' });

  const medsNode = activeMeds.length > 0
    ? ui.el('ul', { class: 'compact-list' }, activeMeds.map((entry) => ui.el('li', { text: medLabel(entry) })))
    : ui.el('p', { class: 'text-muted', text: 'No active medications recorded.' });

  const lastVisitNode = lastVisit && typeof lastVisit === 'object'
    ? ui.el('div', { class: 'last-visit' },
        ui.el('p', { class: 'last-visit__date', text: ui.displayDate(firstValue(lastVisit, ['occurred_at', 'date'])) || 'Date not recorded' }),
        ui.el('p', { class: 'last-visit__type', text: firstValue(lastVisit, ['encounter_type', 'type']) || 'Visit' }),
        firstValue(lastVisit, ['summary', 'description'])
          ? ui.el('p', { class: 'text-muted', text: localizeClinicalText(firstValue(lastVisit, ['summary', 'description'])) })
          : null,
        ui.el('p', { class: 'field-hint', text: `${visitCount} recorded visit${visitCount === 1 ? '' : 's'}` }),
      )
    : ui.el('p', { class: 'text-muted', text: 'No visits recorded.' });

  region.append(
    ui.el('div', { class: 'summary-grid' },
      block('Last visit', lastVisitNode),
      block('Vitals', vitalsSummaryNode(vitals)),
      block('Observed treatment response', responseListNode(responses)),
      block('Latest labs', labsNode),
      block('Active medications', medsNode),
    ),
    block('Diagnoses and ICD-10', diagnosesNode),
  );

  renderEncounters(encounters);
}

function renderEncounters(encounters) {
  const region = document.getElementById('encounters-region');
  if (!region) return;
  ui.clear(region);

  const encountersNode = encounters.length > 0
    ? ui.el('ol', { class: 'timeline' }, encounters.map((encounter) => {
        const date = ui.formatDate(firstValue(encounter, ['date', 'encounter_date', 'occurred_at', 'datetime', 'start']));
        const type = firstValue(encounter, ['type', 'encounter_type', 'kind']);
        const text = localizeClinicalText(firstValue(encounter, ['summary', 'reason', 'description', 'note']));
        return ui.el('li', { class: 'timeline__item' },
          ui.el('p', { class: 'timeline__meta' },
            ui.el('span', { text: date || 'Date not recorded' }),
            type ? ui.el('span', { class: 'badge badge--neutral', text: String(type) }) : null,
          ),
          text ? ui.el('p', { class: 'timeline__text', text }) : null,
        );
      }))
    : ui.el('p', { class: 'text-muted', text: 'No encounters recorded.' });

  region.append(encountersNode);
}

async function renderLabTrends(payload) {
  state.labTrendsPayload = payload;
  const region = document.getElementById('lab-trends-region');
  if (!region) return;
  ui.clear(region);
  const series = Array.isArray(payload && payload.series) ? payload.series : [];
  const usable = series.filter((entry) => Array.isArray(entry.points) && entry.points.length > 0);
  if (usable.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No lab trends',
      message: 'No numeric lab results are available for a trend chart.',
      headingTag: 'h3',
    });
    return;
  }

  const gridHost = ui.el('div', { class: 'lab-chart-grid-host' });
  region.append(gridHost);

  const graphify = await loadGraphify();
  graphify.renderLabTrendPanels(gridHost, {
    series: usable.map((entry) => ({
      testName: localizeClinicalText(entry.test_name || entry.test_code),
      testCode: entry.test_code,
      unit: entry.unit,
      refLow: entry.ref_low,
      refHigh: entry.ref_high,
      abnormalCount: entry.abnormal_count,
      points: entry.points.map((point) => ({
        x: point.collected_at,
        y: point.value_num,
        flag: point.flag,
      })),
    })),
  });

  if (payload.truncated) {
    region.append(ui.el('p', {
      class: 'field-hint',
      text: 'Showing the most recent points for each test; older points are outside the chart window.',
    }));
  }
}

async function renderOutcomes(payload) {
  state.outcomesPayload = payload;
  const region = document.getElementById('outcomes-region');
  if (!region) return;
  ui.clear(region);
  const summary = payload && payload.summary ? payload.summary : {};
  const encounterPage = payload && payload.encounters ? payload.encounters : {};
  const encounters = asList(encounterPage.items);
  state.summary = summary;
  rememberSummaryCitations(summary);
  for (const encounter of encounters) {
    const id = firstValue(encounter, ['id', 'encounter_id']);
    if (id != null) state.encountersById.set(String(id), encounter);
    rememberEncounterCitation(encounter);
  }
  const chronological = [...encounters].reverse();
  const responses = asList(firstValue(summary, ['medication_responses']));

  const graphify = await loadGraphify();
  const chartGrid = ui.el('div', { class: 'outcome-chart-grid' });
  const addChart = (title, description, series, ariaLabel) => {
    if (!series.length) return;
    const host = ui.el('div', { class: 'outcome-chart-host' });
    graphify.renderLineChart(host, {
      series,
      ariaLabel,
      tableCaption: title,
      valueFormatter: (value) => String(value),
      dateFormatter: (value) => ui.displayDate(value),
    });
    chartGrid.append(
      ui.el('section', { class: 'outcome-chart' },
        ui.el('h3', { class: 'outcome-section__title', text: title }),
        ui.el('p', { class: 'field-hint', text: description }),
        host,
      ),
    );
  };

  addChart(
    'Blood pressure',
    'Systolic and diastolic readings recorded at visits (mmHg).',
    [
      {
        key: 'systolic',
        label: 'Systolic',
        className: 'outcome-line outcome-line--systolic',
        points: chronological
          .filter((entry) => entry.systolic_bp != null)
          .map((entry) => ({ x: entry.occurred_at, y: entry.systolic_bp })),
      },
      {
        key: 'diastolic',
        label: 'Diastolic',
        className: 'outcome-line outcome-line--diastolic',
        points: chronological
          .filter((entry) => entry.diastolic_bp != null)
          .map((entry) => ({ x: entry.occurred_at, y: entry.diastolic_bp })),
      },
    ].filter((series) => series.points.length > 0),
    'Blood pressure trend across recorded visits',
  );

  addChart(
    'Weight',
    'Per-visit weight snapshot (kg).',
    [{
      key: 'weight',
      label: 'Weight',
      className: 'outcome-line outcome-line--weight',
      points: chronological
        .filter((entry) => entry.weight_kg != null)
        .map((entry) => ({ x: entry.occurred_at, y: entry.weight_kg })),
    }].filter((series) => series.points.length > 0),
    'Weight trend across recorded visits',
  );

  addChart(
    'Heart rate',
    'Per-visit heart rate (bpm).',
    [{
      key: 'heart-rate',
      label: 'Heart rate',
      className: 'outcome-line outcome-line--heart',
      points: chronological
        .filter((entry) => entry.heart_rate != null)
        .map((entry) => ({ x: entry.occurred_at, y: entry.heart_rate })),
    }].filter((series) => series.points.length > 0),
    'Heart rate trend across recorded visits',
  );

  const visitNode = encounters.length > 0
    ? ui.el('ol', { class: 'timeline' }, encounters.slice(0, 10).map((encounter) => {
        const vitals = [
          encounter.systolic_bp != null && encounter.diastolic_bp != null
            ? `BP ${encounter.systolic_bp}/${encounter.diastolic_bp}`
            : null,
          encounter.weight_kg != null ? `Weight ${encounter.weight_kg} kg` : null,
          encounter.heart_rate != null ? `HR ${encounter.heart_rate}` : null,
        ].filter(Boolean).join(' · ');
        return ui.el('li', { class: 'timeline__item' },
          ui.el('p', { class: 'timeline__meta' },
            ui.el('span', { text: ui.formatDate(firstValue(encounter, ['occurred_at'])) || 'Date not recorded' }),
            firstValue(encounter, ['encounter_type'])
              ? ui.el('span', { class: 'badge badge--neutral', text: String(firstValue(encounter, ['encounter_type'])) })
              : null,
          ),
          firstValue(encounter, ['summary'])
            ? ui.el('p', { class: 'timeline__text', text: localizeClinicalText(firstValue(encounter, ['summary'])) })
            : null,
          vitals ? ui.el('p', { class: 'field-hint', text: vitals }) : null,
        );
      }))
    : ui.el('p', { class: 'text-muted', text: 'No visits recorded.' });

  region.append(
    ui.el('div', { class: 'outcome-layout' },
      ui.el('section', { class: 'outcome-section' },
        ui.el('h3', { class: 'outcome-section__title', text: 'Vitals trend' }),
        chartGrid,
      ),
      ui.el('section', { class: 'outcome-section' },
        ui.el('h3', { class: 'outcome-section__title', text: 'Medication response' }),
        ui.el('p', { class: 'field-hint', text: 'Observed change in the recorded values. Not a causal or treatment-efficacy claim.' }),
        responseListNode(responses, { compact: false }),
      ),
      ui.el('section', { class: 'outcome-section' },
        ui.el('h3', { class: 'outcome-section__title', text: 'Recent visits' }),
        visitNode,
      ),
    ),
  );
}

function loadOutcomes() {
  const region = document.getElementById('outcomes-region');
  if (!region) return;
  const id = encodeURIComponent(state.patientId);
  loadSection(
    region,
    cache.keyFor(`/patients/${id}/outcomes`),
    async () => {
      const [summary, encounters] = await Promise.all([
        api.get(`/patients/${id}/summary`),
        api.get(`/patients/${id}/encounters`, { limit: 100, offset: 0 }),
      ]);
      return { summary, encounters };
    },
    renderOutcomes,
    { loadingLabel: 'Loading outcomes' },
  );
}

function labsFiltersActive() {
  const filters = state.labsFilters || {};
  return Boolean(filters.abnormalOnly || filters.fromDate || filters.toDate);
}

function labFilterQuery() {
  const filters = state.labsFilters || {};
  const query = { limit: PAGE_SIZE, offset: state.labsOffset };
  if (filters.abnormalOnly) query.abnormal_only = 'true';
  if (filters.fromDate) query.from_date = filters.fromDate;
  if (filters.toDate) query.to_date = filters.toDate;
  return query;
}

function initLabsFilters() {
  const abnormal = document.getElementById('labs-abnormal-only');
  const fromDate = document.getElementById('labs-from-date');
  const toDate = document.getElementById('labs-to-date');
  const clear = document.getElementById('labs-filters-clear');
  if (!abnormal && !fromDate && !toDate && !clear) return;
  const apply = () => {
    state.labsFilters = {
      abnormalOnly: Boolean(abnormal && abnormal.checked),
      fromDate: fromDate ? String(fromDate.value || '') : '',
      toDate: toDate ? String(toDate.value || '') : '',
    };
    state.labsOffset = 0;
    loadLabs();
  };
  if (abnormal) abnormal.addEventListener('change', apply);
  if (fromDate) fromDate.addEventListener('change', apply);
  if (toDate) toDate.addEventListener('change', apply);
  if (clear) {
    clear.addEventListener('click', () => {
      if (abnormal) abnormal.checked = false;
      if (fromDate) fromDate.value = '';
      if (toDate) toDate.value = '';
      apply();
    });
  }
}

function formatLabDeltaNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return String(value ?? '');
  return number.toLocaleString(undefined, { maximumFractionDigits: 3 });
}

function labChangeCell(lab) {
  if (lab.changeAbs == null && lab.changePct == null) {
    return ui.el('td', { 'data-label': 'Change' },
      ui.el('span', { class: 'text-muted', text: 'No previous result' }),
    );
  }
  const delta = Number(lab.changeAbs);
  const pct = lab.changePct == null ? null : Number(lab.changePct);
  const direction = Number.isFinite(delta) && delta < 0 ? 'down' : (Number.isFinite(delta) && delta > 0 ? 'up' : 'flat');
  const arrow = direction === 'up' ? '↑' : direction === 'down' ? '↓' : '→';
  const deltaText = Number.isFinite(delta)
    ? `${delta > 0 ? '+' : ''}${formatLabDeltaNumber(delta)}`
    : String(lab.changeAbs);
  const pctText = pct != null && Number.isFinite(pct)
    ? ` (${pct > 0 ? '+' : ''}${formatLabDeltaNumber(pct)}%)`
    : '';
  const previousText = lab.previousValue != null
    ? `Prev ${formatLabDeltaNumber(lab.previousValue)} · `
    : '';
  const when = lab.previousCollected ? ` · ${ui.displayDate(lab.previousCollected)}` : '';
  const title = lab.previousValue != null
    ? `Previous result: ${formatLabDeltaNumber(lab.previousValue)}${when}`
    : 'Previous result recorded';
  return ui.el('td', { 'data-label': 'Change' },
    ui.el('span', {
      class: `lab-delta lab-delta--${direction}`,
      title,
      text: `${previousText}${deltaText}${pctText} ${arrow}`,
    }),
  );
}

function renderLabs(page) {
  state.labsPage = page;
  const region = document.getElementById('labs-region');
  const labs = asList(page.items);
  state.labsTotal = Number.isFinite(page.total) ? page.total : labs.length;
  for (const lab of labs) {
    const id = firstValue(lab, ['id', 'lab_result_id']);
    if (id != null) state.labsById.set(String(id), lab);
    rememberLabCitation(lab);
  }

  if (labs.length === 0) {
    ui.renderEmptyState(region, labsFiltersActive()
      ? {
          title: 'No matching lab results',
          message: 'No lab results match these filters. Clear or adjust the filters.',
          headingTag: 'h3',
        }
      : {
          title: 'No lab results',
          message: 'No lab results are recorded for this patient.',
          headingTag: 'h3',
        });
    return;
  }

  ui.clear(region);
  const table = ui.el('table', { class: 'table table-stack tabular-nums' },
    ui.el('thead', {},
      ui.el('tr', {},
        ui.el('th', { scope: 'col', text: 'Test' }),
        ui.el('th', { scope: 'col', text: 'Value' }),
        ui.el('th', { scope: 'col', text: 'Change' }),
        ui.el('th', { scope: 'col', text: 'Unit' }),
        ui.el('th', { scope: 'col', text: 'Reference range' }),
        ui.el('th', { scope: 'col', text: 'Status' }),
        ui.el('th', { scope: 'col', text: 'Collected' }),
      ),
    ),
    ui.el('tbody', {}, labs.map((entry) => {
      const lab = normalizeLab(entry);
      return ui.el('tr', {},
        ui.el('td', { 'data-label': 'Test', text: lab.name }),
        ui.el('td', { 'data-label': 'Value', text: lab.value != null ? String(lab.value) : 'Not recorded' }),
        labChangeCell(lab),
        ui.el('td', { 'data-label': 'Unit', text: lab.unit || 'Not recorded' }),
        ui.el('td', { 'data-label': 'Reference range', text: lab.range || 'Not recorded' }),
        ui.el('td', { 'data-label': 'Status' }, statusBadge(lab.status)),
        ui.el('td', { 'data-label': 'Collected', text: ui.displayDate(lab.collected) }),
      );
    })),
  );

  region.append(
    ui.el('div', {
      class: 'table-scroll',
      role: 'region',
      'aria-label': 'Lab results',
      tabindex: '0',
    }, table),
  );
  const paginationHost = ui.el('div', {});
  region.append(paginationHost);
  ui.renderPagination(paginationHost, {
    total: state.labsTotal,
    limit: PAGE_SIZE,
    offset: state.labsOffset,
    count: labs.length,
    itemLabel: 'lab results',
    onChange: (nextOffset) => {
      state.labsOffset = nextOffset;
      loadLabs();
    },
  });
}

function renderPrescriptions(page) {
  state.prescriptionsPage = page;
  const region = document.getElementById('prescriptions-region');
  const prescriptions = asList(page.items);
  state.prescriptionsTotal = Number.isFinite(page.total)
    ? page.total
    : prescriptions.length;
  for (const prescription of prescriptions) {
    const id = firstValue(prescription, ['id', 'prescription_id']);
    if (id != null) state.prescriptionsById.set(String(id), prescription);
    rememberPrescriptionCitation(prescription);
  }

  if (prescriptions.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No prescriptions',
      message: 'No prescriptions are recorded for this patient.',
      headingTag: 'h3',
    });
    return;
  }

  ui.clear(region);
  const table = ui.el('table', { class: 'table table-stack tabular-nums' },
    ui.el('thead', {},
      ui.el('tr', {},
        ui.el('th', { scope: 'col', text: 'Medication' }),
        ui.el('th', { scope: 'col', text: 'Dose' }),
        ui.el('th', { scope: 'col', text: 'Route' }),
        ui.el('th', { scope: 'col', text: 'Frequency' }),
        ui.el('th', { scope: 'col', text: 'Status' }),
        ui.el('th', { scope: 'col', text: 'Start' }),
        ui.el('th', { scope: 'col', text: 'End' }),
      ),
    ),
    ui.el('tbody', {}, prescriptions.map((entry) => {
      const rx = normalizePrescription(entry);
      return ui.el('tr', {},
        ui.el('td', { 'data-label': 'Medication', text: rx.medication }),
        ui.el('td', { 'data-label': 'Dose', text: rx.dose || 'Not recorded' }),
        ui.el('td', { 'data-label': 'Route', text: rx.route || 'Not recorded' }),
        ui.el('td', { 'data-label': 'Frequency', text: rx.frequency || 'Not recorded' }),
        ui.el('td', { 'data-label': 'Status' }, statusBadge(rx.status)),
        ui.el('td', { 'data-label': 'Start', text: ui.displayDate(rx.startDate) }),
        ui.el('td', { 'data-label': 'End', text: rx.endDate ? ui.displayDate(rx.endDate) : 'Ongoing / not recorded' }),
      );
    })),
  );

  region.append(
    ui.el('div', {
      class: 'table-scroll',
      role: 'region',
      'aria-label': 'Prescriptions',
      tabindex: '0',
    }, table),
  );
  const paginationHost = ui.el('div', {});
  region.append(paginationHost);
  ui.renderPagination(paginationHost, {
    total: state.prescriptionsTotal,
    limit: PAGE_SIZE,
    offset: state.prescriptionsOffset,
    count: prescriptions.length,
    itemLabel: 'prescriptions',
    onChange: (nextOffset) => {
      state.prescriptionsOffset = nextOffset;
      loadPrescriptions();
    },
  });
}

/* ------------------------------------------------------------ follow-ups */

function followUpsCacheKey() {
  return cache.keyFor(`/patients/${encodeURIComponent(state.patientId)}/follow-ups`, {
    limit: 100,
    offset: 0,
  });
}

function loadFollowUps() {
  const region = document.getElementById('followups-region');
  if (!region) return;
  loadSection(
    region,
    followUpsCacheKey(),
    () => api.get(`/patients/${encodeURIComponent(state.patientId)}/follow-ups`, {
      limit: 100,
      offset: 0,
    }),
    renderFollowUps,
    { loadingLabel: 'Loading follow-ups' },
  );
}

function followUpStatusBadge(entry) {
  if (entry && entry.overdue) {
    return ui.el('span', { class: 'badge badge--alert', text: i18n.t('Overdue') });
  }
  return statusBadge(entry && entry.status);
}

async function updateFollowUp(entry, status, button) {
  if (!entry || !entry.id) return;
  if (button) button.disabled = true;
  try {
    await api.patch(
      `/patients/${encodeURIComponent(state.patientId)}/follow-ups/${encodeURIComponent(entry.id)}`,
      { status },
    );
    cache.invalidate(followUpsCacheKey());
    const page = await api.get(`/patients/${encodeURIComponent(state.patientId)}/follow-ups`, {
      limit: 100,
      offset: 0,
    });
    const statusNode = document.getElementById('followups-status');
    if (statusNode) statusNode.textContent = i18n.t('Follow-up updated.');
    renderFollowUps(page);
  } catch (error) {
    if (button) button.disabled = false;
    toast.showToast({ message: api.describeApiError(error).message, tone: 'error' });
  }
}

function renderFollowUps(page) {
  const region = document.getElementById('followups-region');
  if (!region) return;
  state.followUpsPage = page;
  const items = Array.isArray(page && page.items) ? page.items : [];
  ui.clear(region);
  if (items.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No follow-ups recorded',
      message: 'No follow-up requirements have been recorded for this patient.',
      headingTag: 'h3',
    });
    return;
  }
  const canWrite = auth.hasPermission(state.user, 'followup:write');
  const list = ui.el('ul', { class: 'followup-list' });
  for (const entry of items) {
    const actions = ui.el('div', { class: 'followup-item__actions' });
    let actionCount = 0;
    if (canWrite) {
      const addAction = (label, status) => {
        actionCount += 1;
        const button = ui.el('button', {
          class: 'btn btn-secondary btn-sm hit-slop',
          type: 'button',
          onClick: () => {
            void updateFollowUp(entry, status, button);
          },
        }, label);
        actions.append(button);
      };
      if (entry.status === 'due') addAction('Mark booked', 'booked');
      if (entry.status === 'due' || entry.status === 'booked') {
        addAction('Mark completed', 'completed');
        addAction('Cancel', 'cancelled');
      } else if (entry.status === 'completed' || entry.status === 'cancelled') {
        addAction('Reopen', 'due');
      }
    }
    list.append(ui.el('li', {
      class: `followup-item${entry.overdue ? ' followup-item--overdue' : ''}${entry.status === 'completed' || entry.status === 'cancelled' ? ' followup-item--terminal' : ''}`,
    },
      ui.el('div', { class: 'followup-item__main' },
        ui.el('p', { class: 'followup-item__reason', text: entry.reason || 'Follow-up', 'data-no-i18n': '' }),
        ui.el('p', { class: 'followup-item__meta' },
          ui.el('span', { text: `${i18n.t('Due')}: ${ui.displayDate(entry.due_date) || 'Not recorded'}` }),
          entry.lab_result_id
            ? ui.el('span', { class: 'badge badge--info', text: i18n.t('Linked lab') })
            : null,
          followUpStatusBadge(entry),
        ),
      ),
      actionCount > 0 ? actions : null,
    ));
  }
  region.append(list);
}

function initFollowUps() {
  const form = document.getElementById('followup-form');
  if (!form) return;
  if (!auth.hasPermission(state.user, 'followup:write')) {
    form.hidden = true;
    return;
  }
  form.hidden = false;
  const reasonInput = document.getElementById('followup-reason');
  const dueInput = document.getElementById('followup-due-date');
  const errorNode = document.getElementById('followup-error');
  const submit = document.getElementById('followup-submit');
  if (!reasonInput || !dueInput || !submit) return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const reason = reasonInput.value.trim();
    const dueDate = dueInput.value;
    if (errorNode) {
      errorNode.hidden = true;
      errorNode.textContent = '';
    }
    if (!reason) {
      if (errorNode) {
        errorNode.textContent = i18n.t('Enter a follow-up reason.');
        errorNode.hidden = false;
      }
      reasonInput.focus();
      return;
    }
    if (!dueDate) {
      if (errorNode) {
        errorNode.textContent = i18n.t('Choose a due date.');
        errorNode.hidden = false;
      }
      dueInput.focus();
      return;
    }
    ui.setBusy(submit, true, 'Adding…');
    try {
      await api.post(`/patients/${encodeURIComponent(state.patientId)}/follow-ups`, {
        reason,
        due_date: dueDate,
      });
      reasonInput.value = '';
      dueInput.value = '';
      cache.invalidate(followUpsCacheKey());
      const page = await api.get(`/patients/${encodeURIComponent(state.patientId)}/follow-ups`, {
        limit: 100,
        offset: 0,
      });
      const statusNode = document.getElementById('followups-status');
      if (statusNode) statusNode.textContent = i18n.t('Follow-up added.');
      renderFollowUps(page);
    } catch (error) {
      if (errorNode) {
        errorNode.textContent = api.describeApiError(error).message;
        errorNode.hidden = false;
      }
      toast.showToast({ message: api.describeApiError(error).message, tone: 'error' });
    } finally {
      ui.setBusy(submit, false);
    }
  });
}

/* ------------------------------------------------------------- timeline */

const TIMELINE_KIND_LABELS = {
  encounter: 'Encounter',
  lab: 'Lab result',
  prescription: 'Prescription',
  followup: 'Follow-up',
  appointment: 'Appointment',
  note: 'Clinical note',
};
const TIMELINE_KIND_ICONS = {
  encounter: 'calendar',
  lab: 'flask',
  prescription: 'capsule',
  followup: 'check',
  appointment: 'calendar',
  note: 'clipboard',
};
const TIMELINE_KIND_TABS = {
  encounter: 'tab-encounters',
  lab: 'tab-labs',
  prescription: 'tab-prescriptions',
  followup: 'tab-followups',
  appointment: null,
  note: null,
};
const NOTE_TYPE_LABELS = {
  progress_note: 'Progress note',
  consult_note: 'Consult note',
  telehealth_note: 'Telehealth note',
  nurse_note: 'Nurse note',
};

function timelineQuery() {
  const query = {
    limit: PAGE_SIZE,
    offset: state.timelineOffset,
  };
  if (state.timelineFilters.type) query.types = state.timelineFilters.type;
  if (state.timelineFilters.from) query.from_date = state.timelineFilters.from;
  if (state.timelineFilters.to) query.to_date = state.timelineFilters.to;
  return query;
}

function timelineCacheKey() {
  return cache.keyFor(
    `/patients/${encodeURIComponent(state.patientId)}/timeline`,
    timelineQuery(),
  );
}

function loadTimeline() {
  const region = document.getElementById('timeline-region');
  if (!region) return;
  const query = timelineQuery();
  const seq = ++state.timelineLoadSeq;
  loadSection(
    region,
    timelineCacheKey(),
    () => api.get(`/patients/${encodeURIComponent(state.patientId)}/timeline`, query),
    (page) => {
      if (seq !== state.timelineLoadSeq) return;
      renderTimeline(page);
    },
    { loadingLabel: 'Loading timeline' },
  );
}

function timelineDate(item, withTime = true) {
  if (item.date_precision === 'date') return ui.displayDate(item.occurred_at) || '—';
  return (withTime ? ui.formatDateTime(item.occurred_at) : ui.formatDate(item.occurred_at)) || '—';
}

function openTimelineNote(item) {
  const body = ui.el('div', { class: 'timeline-note-dialog' });
  const loading = ui.el('p', { class: 'text-muted', text: i18n.t('Loading note…') });
  body.append(loading);
  const closeButton = ui.el('button', {
    class: 'btn btn-primary',
    type: 'button',
    onClick: () => handle.close(),
  }, i18n.t('Close'));
  const handle = ui.openDialog({
    title: i18n.t('Clinical note'),
    bodyNodes: [body],
    actionNodes: [closeButton],
  });
  api.get(`/patients/${encodeURIComponent(state.patientId)}/notes/${encodeURIComponent(item.id)}`)
    .then((note) => {
      ui.clear(body);
      body.append(
        ui.el('p', { class: 'field-hint', text: `${ui.formatDateTime(note.created_at)}${note.author_display_name ? ` · ${note.author_display_name}` : ''}` }),
        ui.el('h3', { text: i18n.t(NOTE_TYPE_LABELS[note.note_type] || note.note_type) }),
        ui.el('h4', { text: i18n.t('Symptoms') }),
        ui.el('p', { text: note.symptoms || i18n.t('Not recorded') }),
        ui.el('h4', { text: i18n.t('Assessment') }),
        ui.el('p', { text: note.assessment || i18n.t('Not recorded') }),
        ui.el('h4', { text: i18n.t('Proposed plan') }),
        ui.el('p', { text: note.proposed_plan || i18n.t('Not recorded') }),
        ui.el('h4', { text: i18n.t('Note body') }),
        ui.el('p', { text: note.body || i18n.t('Not recorded') }),
      );
    })
    .catch((error) => {
      ui.clear(body);
      body.append(ui.el('p', { class: 'field-error', role: 'alert', text: api.describeApiError(error).message }));
    });
}

function timelineDetailNodes(item) {
  const nodes = [];
  if (item.kind === 'lab') {
    const value = item.lab_value_num != null
      ? `${item.lab_value_num}${item.lab_unit ? ` ${item.lab_unit}` : ''}`
      : (item.lab_value_text || i18n.t('Not recorded'));
    const reviewLabels = {
      open: 'Open',
      acknowledged: 'Acknowledged',
      followed_up: 'Follow-up linked',
      reviewed: 'Reviewed',
    };
    nodes.push(ui.el('p', { class: 'timeline-item__detail' },
      ui.el('strong', { text: value }),
      item.lab_flag ? ui.el('span', { class: `badge ${item.lab_flag === 'normal' ? 'badge--ok' : 'badge--warn'}`, text: i18n.t(item.lab_flag === 'high' ? 'High' : item.lab_flag === 'low' ? 'Low' : item.lab_flag === 'normal' ? 'Normal' : 'Unclassified') }) : null,
      item.lab_ref_low != null || item.lab_ref_high != null
        ? ui.el('span', { class: 'text-muted', text: `${i18n.t('Reference')}: ${item.lab_ref_low ?? '—'} – ${item.lab_ref_high ?? '—'}` })
        : null,
    ));
    if (item.lab_review_status) {
      nodes.push(ui.el('p', { class: 'timeline-item__detail' },
        ui.el('span', {
          class: `badge ${item.lab_review_status === 'reviewed' ? 'badge--ok' : 'badge--info'}`,
          text: i18n.t(reviewLabels[item.lab_review_status] || item.lab_review_status),
        }),
        item.lab_follow_up_status && item.lab_follow_up_status !== 'cancelled'
          ? ui.el('span', { class: 'badge badge--neutral', text: `${i18n.t('Follow-up')}: ${i18n.t(item.lab_follow_up_status)}` })
          : item.lab_follow_up_status === 'cancelled'
            ? ui.el('span', { class: 'badge badge--alert', text: i18n.t('Follow-up cancelled — action needed') })
            : null,
      ));
    }
  } else if (item.kind === 'prescription') {
    if (item.subtitle) nodes.push(ui.el('p', { class: 'timeline-item__detail', text: item.subtitle, 'data-no-i18n': '' }));
  } else if (item.kind === 'followup') {
    if (item.lab_result_id) {
      nodes.push(ui.el('p', { class: 'timeline-item__detail' },
        ui.el('span', { class: 'badge badge--info', text: i18n.t('Linked lab') }),
      ));
    }
    const parts = [];
    if (item.follow_up_due_date) parts.push(`${i18n.t('Due date')}: ${ui.displayDate(item.follow_up_due_date)}`);
    if (item.status) parts.push(i18n.t(item.status));
    if (parts.length) nodes.push(ui.el('p', { class: 'timeline-item__detail', text: parts.join(' · ') }));
  } else if (item.kind === 'appointment') {
    if (item.doctor_display_name) nodes.push(ui.el('p', { class: 'timeline-item__detail', text: item.doctor_display_name, 'data-no-i18n': '' }));
  } else if (item.kind === 'note') {
    if (item.author_display_name) nodes.push(ui.el('p', { class: 'timeline-item__detail', text: item.author_display_name, 'data-no-i18n': '' }));
  } else if (item.kind === 'encounter' && item.subtitle) {
    nodes.push(ui.el('p', { class: 'timeline-item__detail timeline-item__summary', text: item.subtitle, 'data-no-i18n': '' }));
  }
  if (item.status && item.kind !== 'followup') {
    nodes.push(ui.el('span', { class: 'badge badge--neutral', text: i18n.t(item.status) }));
  }
  return nodes;
}

function renderTimeline(page) {
  const region = document.getElementById('timeline-region');
  if (!region) return;
  state.timelinePage = page;
  const items = Array.isArray(page && page.items) ? page.items : [];
  ui.clear(region);
  if (items.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No timeline events found',
      message: 'No recorded events match these filters.',
      headingTag: 'h3',
    });
  } else {
    const list = ui.el('ol', { class: 'timeline-list', 'aria-label': i18n.t('Patient timeline') });
    for (const item of items) {
      let title = item.title || '';
      if (item.kind === 'appointment') title = appointmentTypeLabel(item.title, i18n.t('Appointment'));
      if (item.kind === 'note') title = i18n.t(NOTE_TYPE_LABELS[item.note_type] || item.note_type || 'Clinical note');
      const kindLabel = i18n.t(TIMELINE_KIND_LABELS[item.kind] || item.kind);
      const actions = ui.el('div', { class: 'timeline-item__actions' });
      if (item.kind === 'note') {
        actions.append(ui.el('button', {
          class: 'btn btn-secondary btn-sm hit-slop',
          type: 'button',
          'aria-label': `${i18n.t('Open note')} ${item.title} ${timelineDate(item)}`,
          onClick: () => openTimelineNote(item),
        }, i18n.t('Open note')));
      } else {
        const tabId = TIMELINE_KIND_TABS[item.kind];
        if (tabId) {
          actions.append(ui.el('button', {
            class: 'btn btn-secondary btn-sm hit-slop',
            type: 'button',
            'aria-label': `${i18n.t('Open section')} — ${kindLabel}: ${title}`,
            onClick: () => document.getElementById(tabId)?.click(),
          }, i18n.t('Open section')));
        } else if (item.kind === 'appointment') {
          actions.append(ui.el('a', {
            class: 'btn btn-secondary btn-sm hit-slop',
            href: `appointments.html?appointment=${encodeURIComponent(item.id)}`,
            'aria-label': `${i18n.t('Open appointment')} — ${title} ${timelineDate(item)}`,
          }, i18n.t('Open appointment')));
        }
      }
      const card = ui.el('li', {
        class: `timeline-item timeline-item--${item.kind}`,
        'data-kind': item.kind,
      },
        ui.el('span', { class: 'timeline-item__marker', 'aria-hidden': 'true' }, ui.icon(TIMELINE_KIND_ICONS[item.kind] || 'clock', 'icon--sm')),
        ui.el('article', { class: 'card timeline-item__card' },
          ui.el('div', { class: 'timeline-item__head' },
            ui.el('span', { class: 'badge badge--neutral', text: kindLabel }),
            ui.el('time', {
              class: 'timeline-item__time',
              datetime: item.occurred_at,
              text: timelineDate(item),
            }),
          ),
          ui.el('h3', { class: 'timeline-item__title', text: title, 'data-no-i18n': item.kind === 'followup' ? '' : null }),
          item.subtitle && ['lab', 'prescription', 'appointment', 'note'].includes(item.kind)
            ? ui.el('p', { class: 'timeline-item__subtitle', text: item.subtitle, 'data-no-i18n': '' })
            : null,
          ...timelineDetailNodes(item),
          actions,
        ),
      );
      list.append(card);
    }
    region.append(list);
  }
  const paginationHost = document.getElementById('timeline-pagination');
  if (paginationHost) {
    ui.clear(paginationHost);
    ui.renderPagination(paginationHost, {
      total: Number(page && page.total) || items.length,
      limit: PAGE_SIZE,
      offset: state.timelineOffset,
      count: items.length,
      itemLabel: 'timeline events',
      onChange: (nextOffset) => {
        state.timelineOffset = nextOffset;
        loadTimeline();
      },
    });
  }
}

function initTimelineFilters() {
  const form = document.getElementById('timeline-filters');
  if (!form) return;
  const typeInput = document.getElementById('timeline-type');
  const fromInput = document.getElementById('timeline-from');
  const toInput = document.getElementById('timeline-to');
  const statusNode = document.getElementById('timeline-status');
  const applyTimelineFilters = () => {
    if (fromInput && toInput && fromInput.value && toInput.value && fromInput.value > toInput.value) {
      if (statusNode) {
        statusNode.textContent = i18n.t('From date must be on or before To date.');
      }
      return;
    }
    if (statusNode) statusNode.textContent = '';
    state.timelineFilters = {
      type: typeInput ? typeInput.value : '',
      from: fromInput ? fromInput.value : '',
      to: toInput ? toInput.value : '',
    };
    state.timelineOffset = 0;
    tabDataState.timeline = true;
    loadTimeline();
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    applyTimelineFilters();
  });
  typeInput?.addEventListener('change', applyTimelineFilters);
  fromInput?.addEventListener('change', applyTimelineFilters);
  toInput?.addEventListener('change', applyTimelineFilters);
  document.getElementById('timeline-clear')?.addEventListener('click', () => {
    if (typeInput) typeInput.value = '';
    if (fromInput) fromInput.value = '';
    if (toInput) toInput.value = '';
    if (statusNode) statusNode.textContent = '';
    state.timelineFilters = { type: '', from: '', to: '' };
    state.timelineOffset = 0;
    tabDataState.timeline = true;
    loadTimeline();
  });
}

/* ------------------------------------------------------------ data loads */

function loadLabs() {
  const query = labFilterQuery();
  loadSection(
    document.getElementById('labs-region'),
    cache.keyFor(`/patients/${encodeURIComponent(state.patientId)}/labs`, query),
    () => api.get(`/patients/${encodeURIComponent(state.patientId)}/labs`, query),
    renderLabs,
    { loadingLabel: 'Loading lab results' },
  );
}

function loadLabTrends() {
  const region = document.getElementById('lab-trends-region');
  if (!region) return;
  const path = `/patients/${encodeURIComponent(state.patientId)}/labs/trends`;
  loadSection(
    region,
    cache.keyFor(path),
    () => api.get(path),
    renderLabTrends,
    { loadingLabel: 'Loading lab trends' },
  );
}

function loadPrescriptions() {
  const query = { limit: PAGE_SIZE, offset: state.prescriptionsOffset };
  loadSection(
    document.getElementById('prescriptions-region'),
    cache.keyFor(`/patients/${encodeURIComponent(state.patientId)}/prescriptions`, query),
    () => api.get(`/patients/${encodeURIComponent(state.patientId)}/prescriptions`, query),
    renderPrescriptions,
    { loadingLabel: 'Loading prescriptions' },
  );
}

function loadSummary() {
  const encountersRegion = document.getElementById('encounters-region');
  if (encountersRegion && !cache.peek(summaryCacheKey())) {
    ui.renderLoading(encountersRegion, { label: 'Loading encounters', rows: 2 });
  }
  loadSection(
    document.getElementById('summary-region'),
    summaryCacheKey(),
    () => api.get(`/patients/${encodeURIComponent(state.patientId)}/summary`),
    renderSummary,
    {
      loadingLabel: 'Loading patient summary',
      onError: () => {
        if (!encountersRegion) return;
        ui.clear(encountersRegion);
        encountersRegion.append(
          ui.el('div', { class: 'state-panel state-panel--empty' },
            ui.el('h3', { class: 'state-panel__title', text: 'Encounters unavailable' }),
            ui.el('p', {
              class: 'state-panel__text',
              text: 'The patient summary could not be loaded, so encounters are unavailable. Use the retry action in the summary panel.',
            }),
          ),
        );
      },
    },
  );
}

function summaryCacheKey() {
  return cache.keyFor(`/patients/${encodeURIComponent(state.patientId)}/summary`);
}

function loadDemographics() {
  const path = `/patients/${encodeURIComponent(state.patientId)}`;
  loadSection(
    document.getElementById('demographics-region'),
    cache.keyFor(path),
    () => api.get(path),
    renderDemographics,
    // Hero region: the heart loader stands in for the header card, then the
    // real demographics sharpen in (hero loading regions, DESIGN.md item 8).
    { loadingLabel: 'Loading patient demographics', blurVariant: 'hero' },
  );
}

function renderMissingId() {
  const body = ui.clear(document.getElementById('page-body'));
  body.append(
    ui.el('div', { class: 'state-panel state-panel--error', role: 'alert' },
      ui.el('h2', { class: 'state-panel__title', text: 'No patient selected' }),
      ui.el('p', {
        class: 'state-panel__text',
        text: 'This page needs a patient link. Open a patient from the patient list to see its record.',
      }),
      ui.el('div', { class: 'state-panel__actions' },
        ui.el('a', { class: 'btn btn-primary', href: 'patients.html' }, 'Go to patient list'),
      ),
    ),
  );
}

ui.onReady(async () => {
  ui.setRetryHandler(() => window.location.reload());

  const params = new URLSearchParams(window.location.search);
  const patientId = (params.get('id') || '').trim();
  if (!patientId) {
    ui.initChrome({ user: null, active: 'patients', navItems: [] });
    renderMissingId();
    return;
  }
  state.patientId = patientId;

  let user;
  try {
    user = await auth.initAuthChrome({ active: 'patients' });
    if (!user) return;
    state.user = user;
  } catch (error) {
    ui.renderErrorState(document.getElementById('page-body'), error, {
      describe: api.describeApiError,
      onRetry: () => window.location.reload(),
    });
    return;
  }

  // Contextual command-menu actions for this record (AI surfaces follow the
  // same permission gate as the AI Patient tab itself).
  const aiCommands = auth.hasPermission(user, 'patient:read')
    ? [
      {
        id: 'summarize-patient',
        title: 'Summarize this patient',
        hint: 'Ask the assistant for problems, labs, medications, and plan',
        keywords: 'ai assistant summary summarize patient',
        group: 'Actions',
        run: () => {
          openAiPatientTab();
          askAssistant({ questionOverride: i18n.t(SUMMARY_QUESTION) });
        },
      },
      {
        id: 'ask-ai-patient',
        title: 'Ask AI about this patient',
        hint: 'Open AI Patient and focus the question box',
        keywords: 'ai patient ask question patient',
        group: 'Actions',
        run: () => openAiPatientTab({ focusComposer: true }),
      },
      ...PATIENT_SUGGESTIONS.map((question) => ({
        id: `ask-${question}`,
        title: question,
        hint: 'Fill the question box (you review before sending)',
        keywords: 'ai patient question suggestion',
        group: 'Actions',
        run: () => {
          openAiPatientTab();
          fillComposer(question);
        },
      })),
    ]
    : [];
  commandMenu.initCommandMenu({ user, commands: aiCommands });

  // Pre-rendering (prefetch.js): on idle, warm the modules a navigation from
  // this page will likely need (link hints only — nothing is executed early).
  prefetch.warmModules(['assets/js/ai-assistant.js', 'assets/js/patients.js']);

  loadDemographics();
  loadSummary();

  // ================================================================
  // AI PATIENT PANEL (PLAN.md Phase 8 UI) — landed here in the AI Patient
  // tab, anchored to #ai-panel in patient.html. POST /api/v1/ai/ask
  // { patient_id, question } via api.post(); the
  // { answer, used_tools, citations, model, ai_generated } response is
  // rendered as plain text only. 503
  // (dependency_unavailable) is a normal state and renders an honest
  // unavailable panel; 429 renders a retry countdown; other errors go
  // through api.describeApiError. Composer keys: Enter sends, Shift+Enter
  // inserts a new line; compose is disabled while a request is in flight.
  // Quick actions ("Summarize this patient" + suggestion chips) ask real
  // questions of the existing tools. Exchanges are persisted server-side per
  // user and listed as this patient's history (docs/API.md "AI assistant"
  // history) — never in web storage, never logged. The history request is
  // lazy: it starts when the AI Patient tab is first opened (or before the
  // first ask), so the Summary tab does not pay for a hidden panel.
  // ================================================================
  initAiPanel(user);
  initPrintAction(user);
  initRemoveAction(user);
  initCitationNavigation();
  initLabsFilters();
  initFollowUps();
  initTimelineFilters();
  initTabs({ onActivate: ensureTabData });
  document.addEventListener('medicore:languagechange', refreshClinicalSectionsForLanguage);

  // Deep links such as patient.html?id=…#tab-labs open the requested record
  // section without adding another navigation surface.
  const hashTab = typeof window !== 'undefined'
    ? String(window.location.hash || '').replace(/^#/, '')
    : '';
  const hashTarget = hashTab ? document.getElementById(hashTab) : null;
  if (hashTarget && hashTarget.classList && hashTarget.classList.contains('tab')) {
    hashTarget.click();
  }
  if (params.get('brief') === '1' && auth.hasPermission(user, 'patient:read')) {
    // "Prepare Patient Brief" reuses the existing authorized AI Patient
    // summary prompt; it does not add a second briefing generator.
    openAiPatientTab({ focusComposer: false });
    await askAssistant({ questionOverride: i18n.t(SUMMARY_QUESTION) });
  }
  void openPatientJobDeepLink();
});

/* --------------------------------------------------------- record tabs */
// Icon tabs (Summary | Labs | Prescriptions | Encounters | AI Patient)
// switching the section panels. Full ARIA tabs pattern: roving tabindex,
// arrow-key navigation, Home/End support. Every panel keeps loading
// independently.

/** Bring the focused AI workspace or the record tabs into view on tab changes. */
function scrollForTabChange(tab, previous) {
  const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
  if (typeof document !== 'undefined' && document.body) {
    if ((!tab || tab.id !== 'tab-ai-patient') && isAiViewExpanded()) {
      setAiViewExpanded(false, { scroll: false });
    }
    // A focused AI Patient workspace gets the same compact mobile topbar as
    // the full AI Assistant page, freeing height for the conversation.
    document.body.classList.toggle('ai-patient-tab-active', tab && tab.id === 'tab-ai-patient');
  }

  const run = () => {
    if (tab && tab.id === 'tab-ai-patient') {
      const panel = document.getElementById('panel-ai-patient');
      if (panel && typeof panel.scrollIntoView === 'function') {
        panel.scrollIntoView({ block: 'start', behavior });
      }
      // Keep the active tab discoverable when the compact tab strip overflows.
      if (tab && typeof tab.scrollIntoView === 'function') {
        tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior });
      }
      return;
    }
    if (previous && previous.id === 'tab-ai-patient') {
      const tabs = document.querySelector('.tabs');
      if (tabs && typeof tabs.scrollIntoView === 'function') {
        tabs.scrollIntoView({ block: 'start', behavior });
      }
    }
  };

  // The panel becomes visible inside the tab's view-transition update callback,
  // which runs after the synchronous click handler. Scroll after that frame so
  // the workspace lands below the sticky topbar instead of staying off-screen.
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(run));
  } else {
    run();
  }
}

/** Load a hidden tab's data the first time that tab becomes visible. */
function ensureTabData(tab, previous) {
  const id = tab && tab.id;
  scrollForTabChange(tab, previous);
  if (id === 'tab-ai-patient') {
    if (typeof window !== 'undefined') {
      window.__MEDICORE_AI_VIEW = { patientId: state.patientId, tab: 'ai-patient' };
    }
  } else if (typeof window !== 'undefined' && window.__MEDICORE_AI_VIEW?.tab === 'ai-patient') {
    window.__MEDICORE_AI_VIEW = null;
  }
  if (id === 'tab-labs') {
    if (!tabDataState.labs) {
      tabDataState.labs = true;
      loadLabs();
      loadLabTrends();
    }
    return;
  }
  if (id === 'tab-prescriptions') {
    if (!tabDataState.prescriptions) {
      tabDataState.prescriptions = true;
      loadPrescriptions();
    }
    return;
  }
  if (id === 'tab-outcomes') {
    if (!tabDataState.outcomes) {
      tabDataState.outcomes = true;
      loadOutcomes();
    }
    return;
  }
  if (id === 'tab-followups') {
    if (!tabDataState.followups) {
      tabDataState.followups = true;
      loadFollowUps();
    }
    return;
  }
  if (id === 'tab-timeline') {
    if (!tabDataState.timeline) {
      tabDataState.timeline = true;
      loadTimeline();
    }
    return;
  }
  if (id === 'tab-ai-patient') {
    ensureAiHistory();
    void loadPendingAiJobs().then(() => {
      if (window.__MEDICORE_AI_VIEW?.tab === 'ai-patient') renderAiTranscript();
    });
  }
}

function refreshClinicalSectionsForLanguage() {
  if (state.summary) renderSummary(state.summary);
  if (state.labsPage) renderLabs(state.labsPage);
  if (state.prescriptionsPage) renderPrescriptions(state.prescriptionsPage);
  if (state.labTrendsPayload) void renderLabTrends(state.labTrendsPayload);
  if (state.outcomesPayload) void renderOutcomes(state.outcomesPayload);
  if (state.followUpsPage) renderFollowUps(state.followUpsPage);
  if (state.timelinePage) renderTimeline(state.timelinePage);
}

function initTabs({ onActivate } = {}) {
  const tablist = document.querySelector('.tabs');
  if (!tablist) return;
  const tabs = Array.from(tablist.querySelectorAll('.tab'));
  if (tabs.length === 0) return;

  const activate = (tab, { focus = false } = {}) => {
    // Panel swaps run inside a view transition (ui.js wrapper: feature-detected
    // with an instant fallback and reduced-motion opt-out).
    ui.withViewTransition(() => {
      for (const other of tabs) {
        const selected = other === tab;
        other.classList.toggle('is-active', selected);
        other.setAttribute('aria-selected', selected ? 'true' : 'false');
        other.setAttribute('tabindex', selected ? '0' : '-1');
        const panel = document.getElementById(other.getAttribute('aria-controls'));
        if (panel) panel.hidden = !selected;
      }
    });
    if (typeof onActivate === 'function') onActivate(tab, previousTab);
    previousTab = tab;
    if (focus && typeof tab.focus === 'function') tab.focus();
  };

  let previousTab = null;
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activate(tab));
    tab.addEventListener('keydown', (event) => {
      const key = event && event.key;
      if (!key) return;
      let next = null;
      if (key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
      else if (key === 'Home') next = 0;
      else if (key === 'End') next = tabs.length - 1;
      if (next === null) return;
      if (event.preventDefault) event.preventDefault();
      activate(tabs[next], { focus: true });
    });
  });

  const initial = tabs.find((tab) => tab.classList.contains('is-active')) || tabs[0];
  activate(initial);
}

/** Bring the AI Patient tab forward before focusing the composer or asking. */
function openAiPatientTab({ focusComposer = false } = {}) {
  const tab = document.getElementById('tab-ai-patient');
  if (tab && tab.getAttribute('aria-selected') !== 'true') {
    if (typeof tab.click === 'function') tab.click();
  }
  if (focusComposer) {
    const input = document.getElementById('ai-question');
    if (input && typeof input.focus === 'function') input.focus();
  }
}

/** Admin-only soft delete; the button is hidden for every other role. */
function initRemoveAction(user) {
  const button = document.getElementById('remove-patient');
  if (!button) return;
  const canDelete = auth.hasPermission(user, 'patient:delete') && Boolean(state.patientId);
  button.hidden = !canDelete;
  if (!canDelete) return;

  button.addEventListener('click', async () => {
    const heading = document.getElementById('patient-heading');
    const identifier = document.querySelector('#demographics-region .mono');
    const name = heading && heading.textContent ? heading.textContent : 'this patient';
    const mrn = identifier && identifier.textContent ? identifier.textContent : 'Identifier not recorded';
    const confirmed = await ui.confirmDialog({
      title: 'Remove this patient?',
      message: 'The patient will disappear from search, records and appointments. The underlying row, clinical history and audit trail are retained internally.',
      confirmLabel: 'Remove patient',
      cancelLabel: 'Keep patient',
      danger: true,
      details: [
        { label: 'Patient', value: name },
        { label: 'Identifier', value: mrn },
      ],
    });
    if (!confirmed) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
      await api.del(`/patients/${encodeURIComponent(state.patientId)}`);
      cache.invalidate('/patients');
      cache.invalidate(`/patients/${state.patientId}`);
      toast.showToast({ message: 'Patient removed from the application.', tone: 'success' });
      window.location.assign('patients.html');
    } catch (error) {
      toast.showToast({ message: api.describeApiError(error).message, tone: 'error' });
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  });
}

/** Wire the on-demand print workflow (button is hidden without permission). */
function initPrintAction(user) {
  const button = document.getElementById('print-patient-record');
  const statusNode = document.getElementById('print-status');
  const recordNode = document.getElementById('print-record');
  if (!button) return;
  if (!auth.hasPermission(user, 'patient:read') || !state.patientId) {
    button.hidden = true;
    return;
  }

  let modulePromise = null;
  let running = false;
  button.addEventListener('click', async () => {
    if (running) return;
    running = true;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
      if (!modulePromise) modulePromise = import('./print-record.js');
      const printRecord = await modulePromise;
      await printRecord.prepareAndPrint({
        patientId: state.patientId,
        button,
        statusNode,
        recordNode,
      });
    } catch {
      modulePromise = null;
      if (statusNode) {
        ui.clear(statusNode);
        statusNode.hidden = false;
        statusNode.classList.add('print-status--error');
        statusNode.setAttribute('role', 'alert');
        statusNode.append(ui.el('span', {
          text: 'Could not prepare the patient record. The report was not printed.',
        }));
      }
    } finally {
      running = false;
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  });
}

/* ------------------------------------------------------ AI patient panel */

const QUESTION_MAX = 2000;
const aiRequest = { controller: null, following: true, last: null };
const patientVoice = {
  input: null,
  patientId: null,
  pending: false,
  edited: false,
  pendingText: '',
  meta: null,
};
const VOICE_TRANSCRIPT_READY = 'Voice transcript ready. Review and edit it, then press Send voice message.';

// Doctor-fast actions: real questions for the existing MCP tools (the
// canonical summary maps to get_patient_summary; the chips map to the lab,
// prescription, and encounter reads). Nothing decorative, nothing automated.
const SUMMARY_QUESTION =
  'Summarize this patient: active problems, latest lab results, current medications, and the proposed plan.';
let patientSuggestionsExpanded = false;
let patientMoreExpanded = false;

const PATIENT_SUGGESTIONS = [
  'What are the latest abnormal results?',
  'Current medications and proposed plan?',
  'What changed since the last visit?',
  'What recent encounters are recorded?',
];

// Compact, context-gated quick actions. `question` is what the doctor sees /
// reviews in the composer; overview deliberately sends its canonical structured
// prompt directly (the internal prompt never enters the field).
const PATIENT_QUICK_ACTIONS = [
  {
    id: 'overview',
    label: 'Patient Overview',
    question: SUMMARY_QUESTION,
    icon: 'sparkles',
    primary: true,
    available: () => true,
    direct: true,
  },
  {
    id: 'labs',
    label: 'Lab Review',
    question: 'What are the latest laboratory results?',
    icon: 'flask',
    group: 'default',
    available: (ctx) => ctx.hasLabs,
  },
  {
    id: 'trends',
    label: 'Compare Trends',
    question: 'How have the laboratory results changed over time?',
    icon: 'chart',
    group: 'default',
    available: (ctx) => ctx.hasTrends,
  },
  {
    id: 'medications',
    label: 'Medication Review',
    question: 'What medications is this patient taking?',
    icon: 'capsule',
    group: 'default',
    available: (ctx) => ctx.hasMedications,
  },
  {
    id: 'timeline',
    label: 'Clinical Timeline',
    question: 'What is the clinical timeline for this patient?',
    icon: 'calendar',
    group: 'more',
    available: (ctx) => ctx.hasTimeline,
  },
  {
    id: 'encounters',
    label: 'Review Recent Encounters',
    question: 'What recent encounters are recorded?',
    icon: 'clipboard',
    group: 'more',
    available: (ctx) => ctx.hasEncounters,
  },
  {
    id: 'vitals',
    label: 'Review Patient Vitals',
    question: 'What are the recorded vital signs?',
    icon: 'chart',
    group: 'more',
    available: (ctx) => ctx.hasVitals,
  },
  {
    id: 'problems',
    label: 'Review Recorded Problems',
    question: 'What recorded problems does this patient have?',
    icon: 'clipboard',
    group: 'more',
    available: (ctx) => ctx.hasProblems,
  },
];

function setAiStatus(message) {
  const status = document.getElementById('ai-status');
  if (status) status.textContent = message;
}

function isAiViewExpanded() {
  return Boolean(document.body && document.body.classList
    && document.body.classList.contains('ai-patient-view-expanded'));
}

function syncAiExpandButton() {
  const button = document.getElementById('ai-expand-view');
  if (!button) return;
  const expanded = isAiViewExpanded();
  const label = i18n.t(expanded ? 'Collapse view' : 'Expand view');
  button.setAttribute('aria-pressed', expanded ? 'true' : 'false');
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  const text = button.querySelector('.ai-patient-expand__label');
  if (text) text.textContent = label;
}

function setAiViewExpanded(expanded, { focus = false, scroll = true } = {}) {
  if (!document.body) return;
  document.body.classList.toggle('ai-patient-view-expanded', Boolean(expanded));
  syncAiExpandButton();
  if (!scroll) return;
  const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
  const panel = document.getElementById('panel-ai-patient');
  const button = document.getElementById('ai-expand-view');
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (panel && typeof panel.scrollIntoView === 'function') {
        panel.scrollIntoView({ block: 'start', behavior });
      }
      if (focus && button && typeof button.focus === 'function') button.focus();
    });
  } else if (panel && typeof panel.scrollIntoView === 'function') {
    panel.scrollIntoView({ block: 'start', behavior });
  }
}

function syncSendButton() {
  const submit = document.getElementById('ai-submit');
  if (!submit) return;
  const key = patientVoice.pending
    ? (patientVoice.edited ? 'Send as text' : 'Send voice message')
    : 'Send question';
  submit.setAttribute('aria-label', i18n.t(key));
  submit.setAttribute('title', i18n.t(key));
}

function activePatientPendingJobs() {
  return (Array.isArray(state.aiPendingJobs) ? state.aiPendingJobs : []).filter((entry) => (
    entry && entry.job
      && (entry.job.status === 'queued' || entry.job.status === 'running')
  ));
}

function syncPatientStopControl() {
  const busy = Boolean(aiRequest.controller) || activePatientPendingJobs().length > 0;
  const submit = document.getElementById('ai-submit');
  const stop = document.getElementById('ai-stop');
  if (submit) submit.hidden = busy;
  if (stop) stop.hidden = !busy;
}

function syncQuestionCounter() {
  const input = document.getElementById('ai-question');
  const submit = document.getElementById('ai-submit');
  const errorNode = document.getElementById('ai-question-error');
  if (!input || !submit) return;

  const length = input.value.length;
  const over = length > QUESTION_MAX;
  if (over) {
    input.setAttribute('aria-invalid', 'true');
    if (errorNode) {
      errorNode.textContent = `Questions are limited to ${QUESTION_MAX} characters. Shorten your question to ask.`;
      errorNode.hidden = false;
    }
  } else {
    input.removeAttribute('aria-invalid');
    if (errorNode) {
      errorNode.textContent = '';
      errorNode.hidden = true;
    }
  }
  submit.disabled = length === 0
    || over
    || Boolean(aiRequest.controller)
    || Boolean(patientVoice.input && patientVoice.input.isBusy());
  syncSendButton();
  syncPatientStopControl();
}

function setPatientVoiceComposerState(voiceState) {
  const form = document.getElementById('ai-question-form');
  const box = document.getElementById('ai-composer-box');
  const actions = document.getElementById('ai-composer-actions');
  const input = document.getElementById('ai-question');
  const active = ['requesting', 'recording', 'processing', 'error'].includes(voiceState);
  if (form) {
    form.classList.toggle('is-voice-mode', active);
    form.classList.toggle('ai-composer--voice', active);
  }
  if (box) box.classList.toggle('is-voice-active', active);
  if (actions) actions.hidden = active;
  if (input) {
    input.hidden = active;
    input.disabled = active || Boolean(aiRequest.controller);
  }
  if (active) {
    const help = document.getElementById('ai-voice-help');
    if (help) help.hidden = true;
  }
  if (!active) syncQuestionCounter();
}

function initPatientVoice(user) {
  const buttonHost = document.getElementById('ai-voice-button');
  const surfaceHost = document.getElementById('ai-voice-surface-host');
  const help = document.getElementById('ai-voice-help');
  if (!buttonHost || !surfaceHost) return;

  if (!auth.hasPermission(user, 'appointment:write')) {
    buttonHost.hidden = true;
    surfaceHost.hidden = true;
    return;
  }

  buttonHost.hidden = false;
  surfaceHost.hidden = false;
  // Voice transcriptions follow the active interface language (EN or BG)
  // automatically; the AI composer has no spoken-language selector.
  let voiceLanguage = i18n.getLanguage() === 'bg' ? 'bg' : 'en';
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('medicore:languagechange', () => {
      voiceLanguage = i18n.getLanguage() === 'bg' ? 'bg' : 'en';
      if (patientVoice.input) patientVoice.input.setLanguage(voiceLanguage);
      if (help && !help.hidden) help.textContent = i18n.t(VOICE_TRANSCRIPT_READY);
    });
  }

  patientVoice.input = createVoiceInput({
    buttonHost,
    surfaceHost,
    idPrefix: 'patient-voice',
    language: voiceLanguage,
    transcribe: ({ blob, language, signal }) => transcribeViaJob({ blob, language, signal }),
    onRecordingStart: () => {
      patientVoice.patientId = state.patientId;
      patientVoice.pending = false;
      patientVoice.edited = false;
      patientVoice.pendingText = '';
      patientVoice.meta = null;
      syncSendButton();
      if (help) help.hidden = true;
      setAiStatus('Recording');
    },
    onRecordingStop: () => {
      setAiStatus('Transcribing voice message…');
    },
    onTranscriptionStart: () => {
      setAiStatus('Transcribing voice message…');
    },
    onTranscriptionComplete: ({ text, language, model, durationSeconds }) => {
      if (patientVoice.patientId !== state.patientId) return;
      const transcript = typeof text === 'string' ? text.trim() : '';
      if (!transcript) return;
      const input = document.getElementById('ai-question');
      if (!input) return;
      const existing = input.value.trim();
      input.value = existing ? `${existing} ${transcript}` : transcript;
      patientVoice.pending = true;
      patientVoice.edited = false;
      patientVoice.pendingText = input.value;
      patientVoice.meta = {
        language: language || '',
        model: model || '',
        durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : null,
      };
      // The transcript is now the editable composer draft. Reset the reusable
      // recorder to idle so the microphone is available for another recording.
      if (patientVoice.input) patientVoice.input.reset();
      syncQuestionCounter();
      if (help) {
        help.textContent = i18n.t(VOICE_TRANSCRIPT_READY);
        help.hidden = false;
      }
      setAiStatus(VOICE_TRANSCRIPT_READY);
      if (typeof input.focus === 'function') input.focus();
      if (typeof input.setSelectionRange === 'function') {
        const end = input.value.length;
        input.setSelectionRange(end, end);
      }
      if (language) input.setAttribute('lang', language);
      else input.removeAttribute('lang');
    },
    onStateChange: (voiceState) => {
      setPatientVoiceComposerState(voiceState);
    },
    onCancel: ({ phase }) => {
      if (help) help.hidden = true;
      setAiStatus(
        phase === 'requesting' || phase === 'recording'
          ? 'Recording cancelled.'
          : 'Voice message discarded.',
      );
    },
    onError: (error) => {
      if (help) help.hidden = true;
      if (error && typeof error.message === 'string' && error.message.trim()) {
        setAiStatus(i18n.t(error.message));
      }
    },
  });
}

function closestCitationLink(node) {
  let current = node;
  while (current && current.nodeType === 1) {
    if (current.tagName === 'A' && current.getAttribute('data-patient-tab')) return current;
    current = current.parentNode;
  }
  return null;
}

function initCitationNavigation() {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  document.addEventListener('click', (event) => {
    const link = closestCitationLink(event && event.target);
    if (!link) return;
    const tabId = link.getAttribute('data-patient-tab');
    const tab = tabId ? document.getElementById(tabId) : null;
    if (!tab) return;
    if (event.preventDefault) event.preventDefault();
    tab.click();
    if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
      window.history.replaceState(null, '', `#${tabId}`);
    }
  });
}

function jobPayload(job) {
  return {
    answer: job && typeof job.answer === 'string' ? job.answer : '',
    used_tools: Array.isArray(job && job.used_tools) ? job.used_tools : [],
    citations: Array.isArray(job && job.citations) ? job.citations : [],
    model: job && typeof job.model === 'string' ? job.model : '',
  };
}

function ensurePatientPendingJob(job) {
  if (!job || !job.id) return null;
  const existing = state.aiPendingJobs.find((entry) => String(entry.job.id) === String(job.id));
  if (existing) return existing;
  const entry = {
    job,
    question: job.question || '',
    fromVoice: job.source === 'voice',
    meta: null,
    userAt: job.created_at || new Date().toISOString(),
  };
  state.aiPendingJobs.push(entry);
  return entry;
}

function collapseSuggestionsAfterFirstTurn() {
  if (state.aiTurns.length === 1 && patientSuggestionsExpanded) {
    patientSuggestionsExpanded = false;
    renderQuickActions();
  }
}

function appendCompletedJobTurn(job) {
  if (!job || !job.answer) return false;
  if (state.aiTurns.some((turn) => turn.jobId && String(turn.jobId) === String(job.id))) {
    return false;
  }
  const payload = jobPayload(job);
  const assistantAt = job.completed_at || new Date().toISOString();
  state.aiTurns.push({
    question: job.question || '',
    fromVoice: job.source === 'voice',
    meta: null,
    payload,
    userAt: job.created_at || assistantAt,
    assistantAt,
    jobId: job.id,
  });
  recordHistoryEntry(job.question || '', payload);
  collapseSuggestionsAfterFirstTurn();
  return true;
}

async function loadPendingAiJobs() {
  try {
    const page = await aiJobs.listJobs({ limit: 50 });
    const items = Array.isArray(page && page.items) ? page.items : [];
    state.aiPendingJobs = items
      .filter((job) => job
        && (job.status === 'queued' || job.status === 'running')
        && job.patient_id
        && String(job.patient_id) === String(state.patientId))
      .map((job) => ensurePatientPendingJob(job));
  } catch {
    // A recovery read is best-effort; the normal transcript remains usable.
  }
  syncPatientStopControl();
}

async function handlePatientJobFinished(event) {
  const job = event && event.detail ? event.detail.job : null;
  if (!job || !job.patient_id || String(job.patient_id) !== String(state.patientId)) return;
  const index = state.aiPendingJobs.findIndex((entry) => String(entry.job.id) === String(job.id));
  if (index >= 0) state.aiPendingJobs.splice(index, 1);
  syncPatientStopControl();
  if (job.status === 'failed') {
    if (job.error && job.error.code === 'cancelled') {
      renderAiTranscript();
      setAiStatus('Request stopped.');
      return;
    }
    renderAiTranscript();
    const region = document.getElementById('ai-response-region');
    if (region) {
      region.append(ui.el('div', { class: 'state-panel state-panel--empty', role: 'alert' },
        ui.el('h3', { class: 'state-panel__title', text: 'AI Patient request failed' }),
        ui.el('p', {
          class: 'state-panel__text',
          text: (job.error && job.error.message) || i18n.t('The request did not complete. Please try again.'),
        }),
      ));
      scrollChatToBottom();
    }
    return;
  }
  try {
    const detail = await aiJobs.fetchJob(job.id);
    if (appendCompletedJobTurn(detail)) {
      renderAiTranscript();
      scrollChatToBottom();
    }
  } catch {
    renderAiTranscript();
  }
}

async function openPatientJobDeepLink() {
  if (typeof window === 'undefined') return;
  const jobId = new URLSearchParams(window.location.search).get('job');
  if (!jobId) return;
  openAiPatientTab();
  try {
    const job = await aiJobs.fetchJob(jobId);
    if (!job || !job.patient_id || String(job.patient_id) !== String(state.patientId)) return;
    if (job.status === 'queued' || job.status === 'running') {
      ensurePatientPendingJob(job);
      syncPatientStopControl();
      renderAiTranscript();
      return;
    }
    if (job.status === 'completed') {
      appendCompletedJobTurn(job);
      renderAiTranscript();
      scrollChatToBottom();
      return;
    }
    if (job.status === 'failed') {
      if (job.error && job.error.code === 'cancelled') {
        state.aiStopped = [...state.aiStopped, {
          question: typeof job.question === 'string' ? job.question : '',
          fromVoice: job.source === 'voice',
          meta: null,
          at: job.created_at || new Date().toISOString(),
        }];
        renderAiTranscript();
        setAiStatus('Request stopped.');
        return;
      }
      const region = document.getElementById('ai-response-region');
      if (region) {
        region.append(ui.el('div', { class: 'state-panel state-panel--empty', role: 'alert' },
          ui.el('h3', { class: 'state-panel__title', text: 'AI Patient request failed' }),
          ui.el('p', {
            class: 'state-panel__text',
            text: (job.error && job.error.message) || i18n.t('The request did not complete. Please try again.'),
          }),
        ));
      }
    }
  } catch {
    // Foreign/deleted jobs are concealed by the API.
  }
}

function initAiPanel(user) {
  const form = document.getElementById('ai-question-form');
  const input = document.getElementById('ai-question');
  const cancel = document.getElementById('ai-stop');
  if (!form || !input || !cancel) return;

  // The panel is only interactive for accounts that may view patient data;
  // the backend still re-checks every request server-side.
  if (!auth.hasPermission(user, 'patient:read')) {
    form.hidden = true;
    const region = document.getElementById('ai-response-region');
    if (region) {
      ui.clear(region);
      region.append(ui.el('p', {
        class: 'text-muted',
        text: 'AI Patient is only available to accounts that can view this patient. Access is enforced by the backend.',
      }));
    }
    const quickActions = document.getElementById('ai-quick-actions');
    if (quickActions) quickActions.hidden = true;
    const historySection = document.getElementById('ai-history');
    if (historySection) historySection.hidden = true;
    const expandButton = document.getElementById('ai-expand-view');
    if (expandButton) expandButton.hidden = true;
    setAiStatus('AI Patient is not available for this account.');
    return;
  }

  initPatientVoice(user);
  initAiChatScroll();
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('medicore:ai-job-finished', handlePatientJobFinished);
  }
  input.addEventListener('input', () => {
    // Editing a voice transcript turns the pending message into typed text.
    if (patientVoice.pending) patientVoice.edited = true;
    syncQuestionCounter();
  });
  input.addEventListener('keydown', onComposerKeydown);
  const send = document.getElementById('ai-submit');
  if (send) {
    send.addEventListener('click', () => {
      askAssistant();
    });
  }
  cancel.addEventListener('click', () => {
    if (aiRequest.controller) {
      aiRequest.controller.abort();
      return;
    }
    void stopPatientGeneration();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    askAssistant();
  });
  const expandButton = document.getElementById('ai-expand-view');
  if (expandButton) {
    expandButton.addEventListener('click', () => {
      setAiViewExpanded(!isAiViewExpanded(), { focus: true });
    });
    syncAiExpandButton();
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('medicore:languagechange', syncSendButton);
    document.addEventListener('medicore:languagechange', syncAiExpandButton);
    document.addEventListener('medicore:languagechange', () => {
      // Rebuild from the already-authorized raw records so citation dates use
      // the new locale; re-render completed turns while keeping clinical text
      // and the original question/answer language untouched.
      rebuildCitationMetadata();
      if (!aiRequest.controller) renderAiTranscript();
    });
  }
  syncQuestionCounter();
  renderQuickActions();
}

/** Enter sends; Shift+Enter inserts a new line (documented in the hint). */
function onComposerKeydown(event) {
  if (!event || event.key !== 'Enter') return;
  if (event.shiftKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  if (event.preventDefault) event.preventDefault();
  askAssistant();
}

function fillComposer(question) {
  const input = document.getElementById('ai-question');
  if (!input) return;
  const help = document.getElementById('ai-voice-help');
  if (help) help.hidden = true;
  // A quick action replaces the draft, so it is never a pending voice message.
  patientVoice.pending = false;
  patientVoice.edited = false;
  patientVoice.pendingText = '';
  patientVoice.meta = null;
  input.value = i18n.t(question);
  syncQuestionCounter();
  if (typeof input.focus === 'function') input.focus();
}

function renderQuickActions() {
  const host = document.getElementById('ai-quick-actions');
  if (!host) return;
  ui.clear(host);

  const primary = ui.el('button', {
    class: 'btn btn-primary ai-summarize',
    type: 'button',
    onClick: () => {
      // Send the canonical summary prompt directly; never put the internal
      // prompt into the doctor's editable question field.
      askAssistant({ questionOverride: i18n.t(SUMMARY_QUESTION) });
    },
  },
    ui.icon('sparkles', 'icon--sm'),
    ui.el('span', { text: 'Summarize this patient' }),
  );

  const suggestions = ui.el('div', {
    class: 'ai-quick__suggestions',
    id: 'ai-quick-suggestions',
    hidden: !patientSuggestionsExpanded,
  },
    PATIENT_SUGGESTIONS.map((question) => ui.el('button', {
      class: 'chip chip--action hit-slop',
      type: 'button',
      text: question,
      onClick: () => {
        patientSuggestionsExpanded = false;
        fillComposer(question);
        renderQuickActions();
      },
    })),
  );

  const toggleLabel = ui.el('span', {
    text: patientSuggestionsExpanded ? 'Hide suggestions' : 'View suggestions',
  });
  const toggle = ui.el('button', {
    class: 'chip chip--action ai-quick__toggle',
    type: 'button',
    'aria-expanded': patientSuggestionsExpanded ? 'true' : 'false',
    'aria-controls': 'ai-quick-suggestions',
    onClick: () => {
      patientSuggestionsExpanded = !patientSuggestionsExpanded;
      suggestions.hidden = !patientSuggestionsExpanded;
      toggle.setAttribute('aria-expanded', patientSuggestionsExpanded ? 'true' : 'false');
      toggleLabel.textContent = patientSuggestionsExpanded ? 'Hide suggestions' : 'View suggestions';
    },
  },
    ui.icon('chevronDown', 'icon--sm'),
    toggleLabel,
  );

  host.append(primary, toggle, suggestions);
}

function patientCitationOptions({ open = false } = {}) {
  return {
    metadata: citationMetadata,
    patientId: state.patientId,
    onPatientPage: true,
    open,
  };
}

function updateHistoryCount() {
  const list = document.getElementById('ai-history-list');
  const count = document.getElementById('ai-history-count');
  if (!list || !count) return;
  count.textContent = String(list.querySelectorAll('.ai-history__item').length);
}

/** Start the patient-filtered history request at most once, on first need. */
function ensureAiHistory() {
  if (!tabDataState.aiHistory) {
    tabDataState.aiHistory = initAiHistory().catch(() => {});
  }
  return tabDataState.aiHistory;
}

async function initAiHistory() {
  const list = document.getElementById('ai-history-list');
  if (!list) return;
  const key = cache.keyFor('/ai/conversations', {
    limit: 20,
    offset: 0,
    patient_id: state.patientId,
  });
  const renderItems = (page) => {
    const scroller = document.getElementById('ai-chat-scroll');
    const previous = scroller ? scroller.scrollTop : 0;
    aiHistory.renderHistoryList(list, page && Array.isArray(page.items) ? page.items : [], {
      compact: true,
      emptyText: 'No questions about this patient yet.',
      citationOptions: patientCitationOptions(),
    });
    updateHistoryCount();
    // Revalidation/pagination must not pull the reader away from the answer.
    if (scroller) scroller.scrollTop = previous;
  };
  if (!cache.peek(key)) {
    ui.renderLoading(list, {
      label: 'Loading questions about this patient',
      rows: 2,
      wrapperTag: 'li',
    });
  }
  await cache.swr(key, () => aiHistory.fetchHistory({ patientId: state.patientId }), {
    onData: renderItems,
    onError: (error) => {
      aiHistory.renderHistoryFailure(list, error);
      updateHistoryCount();
    },
    onRevalidating: (on) => ui.setSyncIndicator(list, on),
  });
}

/** The just-finished exchange joins this patient's history without a reload. */
function recordHistoryEntry(question, payload) {
  cache.invalidate('/ai/conversations');
  aiHistory.appendHistoryEntry(document.getElementById('ai-history-list'), {
    question,
    answer: payload && typeof payload.answer === 'string' ? payload.answer : '',
    used_tools: Array.isArray(payload && payload.used_tools) ? payload.used_tools : [],
    citations: Array.isArray(payload && payload.citations) ? payload.citations : [],
    model: payload && typeof payload.model === 'string' ? payload.model : '',
    created_at: new Date().toISOString(),
    patient_id: state.patientId,
  }, { compact: true, citationOptions: patientCitationOptions() });
  updateHistoryCount();
}

function chatBubble(variant, ...children) {
  return ui.el('div', { class: `chat-bubble chat-bubble--${variant}` }, children.flat());
}

function chatMeta(text) {
  return ui.el('p', { class: 'chat-bubble__meta', text });
}

function voiceMessageBadge(meta) {
  const duration = meta && Number.isFinite(meta.durationSeconds)
    ? formatDuration(meta.durationSeconds)
    : '';
  return ui.el('p', { class: 'chat-bubble__voice' },
    ui.icon('mic'),
    ui.el('span', { text: 'Voice message' }),
    duration ? ui.el('span', { class: 'chat-bubble__voice-time', text: duration }) : null,
  );
}

function chatScroller() {
  return document.getElementById('ai-chat-scroll');
}

function isNearBottom(scroller) {
  if (!scroller) return true;
  const height = Number(scroller.scrollHeight) || 0;
  const top = Number(scroller.scrollTop) || 0;
  const client = Number(scroller.clientHeight) || 0;
  return height - top - client < 96;
}

function prefersReducedMotion() {
  return typeof globalThis.matchMedia === 'function'
    && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function scrollChatToBottom({ force = false, behavior = null } = {}) {
  const scroller = chatScroller();
  if (!scroller) return;
  if (!force && !aiRequest.following) return;
  // A forced follow (the doctor just sent a turn) jumps immediately so its own
  // scroll event cannot briefly look like the reader scrolled away.
  const mode = force ? 'auto' : (behavior || (prefersReducedMotion() ? 'auto' : 'smooth'));
  if (typeof scroller.scrollTo === 'function') {
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: mode });
  } else {
    scroller.scrollTop = scroller.scrollHeight;
  }
}

function scrollAssistantIntoView(bubble) {
  if (!bubble || !aiRequest.following) return;
  const scroller = chatScroller();
  if (!scroller) return;
  const viewport = Number(scroller.clientHeight) || 0;
  const height = Number(bubble.getBoundingClientRect && bubble.getBoundingClientRect().height) || 0;
  if (viewport <= 0 || height <= viewport * 0.8) {
    scrollChatToBottom();
    return;
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const bubbleRect = bubble.getBoundingClientRect();
  const top = Math.max(
    0,
    Math.round(bubbleRect.top - scrollerRect.top + scroller.scrollTop - 12),
  );
  const mode = prefersReducedMotion() ? 'auto' : 'smooth';
  if (typeof scroller.scrollTo === 'function') {
    scroller.scrollTo({ top, behavior: mode });
  } else {
    scroller.scrollTop = top;
  }
}

function initAiChatScroll() {
  const scroller = chatScroller();
  if (!scroller || typeof scroller.addEventListener !== 'function') return;
  scroller.addEventListener('scroll', () => {
    aiRequest.following = isNearBottom(scroller);
  });
}

function clearEmptyState(region) {
  const empty = region ? region.querySelector('.ai-chat-empty') : null;
  if (empty && empty.parentNode) empty.parentNode.removeChild(empty);
}

function appendUserTurn(region, question, { fromVoice = false, meta = null, at = null } = {}) {
  if (!region) return null;
  clearEmptyState(region);
  const when = ui.formatDateTime(at || new Date().toISOString()) || '';
  const bubble = chatBubble('user',
    fromVoice ? voiceMessageBadge(meta) : null,
    ui.el('p', {
      class: 'chat-bubble__question',
      text: question,
      'data-no-i18n': '',
    }),
    when ? chatMeta(when) : null,
  );
  region.append(bubble);
  return bubble;
}

function appendAssistantTurn(region, payload, { at = null } = {}) {
  if (!region) return null;
  const answer = localizeClinicalAnswer(
    payload && typeof payload.answer === 'string' ? payload.answer.trim() : '',
  );
  const usedTools = Array.isArray(payload && payload.used_tools) ? payload.used_tools : [];
  const citations = Array.isArray(payload && payload.citations) ? payload.citations : [];

  const bubble = chatBubble('assistant');
  bubble.prepend(ui.assistantTurnHead());

  // Markdown is DOM-built (never HTML). The model's duplicate records tail is
  // omitted because the structured, labelled disclosure below replaces it.
  const answerNode = answer
    ? markdown.answerBody(answer, { recordsTail: 'omit' })
    : null;
  bubble.append(
    answerNode || ui.el('p', { class: 'text-muted', text: 'The assistant returned no answer text.' }),
  );

  const sources = aiCitations.sourcesBlock(usedTools);
  if (sources) bubble.append(sources);
  const records = aiCitations.recordsBlock(
    citations,
    patientCitationOptions({ open: citations.length > 0 && citations.length <= 3 }),
  );
  if (records) bubble.append(records);

  const when = ui.formatDateTime(at || new Date().toISOString()) || '';
  if (when) bubble.append(chatMeta(when));
  region.append(bubble);
  return bubble;
}

function renderAiTranscript() {
  const region = document.getElementById('ai-response-region');
  if (!region) return;
  const scroller = chatScroller();
  const previous = scroller ? scroller.scrollTop : 0;
  const followBottom = !scroller || isNearBottom(scroller);
  ui.clear(region);
  const pending = Array.isArray(state.aiPendingJobs) ? state.aiPendingJobs : [];
  const stopped = Array.isArray(state.aiStopped) ? state.aiStopped : [];
  if ((!Array.isArray(state.aiTurns) || state.aiTurns.length === 0)
      && pending.length === 0 && stopped.length === 0) {
    region.append(ui.el('p', { class: 'ai-chat-empty text-muted', text: 'No question asked yet.' }));
    return;
  }
  for (const turn of state.aiTurns) {
    appendUserTurn(region, turn.question, {
      fromVoice: turn.fromVoice,
      meta: turn.meta,
      at: turn.userAt,
    });
    appendAssistantTurn(region, turn.payload, { at: turn.assistantAt });
  }
  for (const item of stopped) {
    appendUserTurn(region, item.question, {
      fromVoice: item.fromVoice,
      meta: item.meta,
      at: item.at,
    });
    region.append(ui.el('p', {
      class: 'text-muted ai-inline-note',
      text: i18n.t('Request stopped.'),
    }));
  }
  for (const entry of pending) {
    appendUserTurn(region, entry.question, {
      fromVoice: entry.fromVoice,
      meta: entry.meta,
      at: entry.userAt,
    });
    region.append(backgroundPatientPendingNode(entry.job));
  }
  if (scroller) {
    if (followBottom) scrollChatToBottom({ force: true });
    else scroller.scrollTop = previous;
  }
}

function backgroundPatientPendingNode(job) {
  return ui.el('div', {
    class: 'state-panel ai-pending ai-background-pending',
    role: 'status',
    'data-job-id': job && job.id ? String(job.id) : '',
  },
    ui.el('div', { class: 'state-panel__media' },
      ui.heartLoader({ size: 'lg', label: '' }),
    ),
    ui.el('p', { class: 'state-panel__title', text: i18n.t('AI Patient is working in the background.') }),
    ui.el('p', {
      class: 'state-panel__text',
      text: i18n.t("You can continue using MediCore. We'll notify you when the response is ready."),
    }),
  );
}

function pendingTurnNode() {
  return ui.el('div', { class: 'state-panel ai-pending', role: 'status' },
    ui.el('div', { class: 'state-panel__media' },
      ui.heartLoader({ size: 'lg', label: '' }),
    ),
    ui.el('p', { class: 'state-panel__title', text: 'Consulting the assistant\u2026' }),
    ui.el('p', {
      class: 'state-panel__text',
      text: 'The assistant is reviewing this record to answer your question.',
    }),
  );
}

function removeNode(node) {
  if (node && node.parentNode) node.parentNode.removeChild(node);
}

function appendInlineError(region, error, retry) {
  if (!region) return;
  if (error instanceof api.ApiError && error.status === 503) {
    region.append(aiUnavailableNode());
    setAiStatus('AI Patient unavailable.');
    return;
  }
  if (error instanceof api.ApiError && error.status === 429) {
    region.append(aiRateLimitedNode(error));
    const seconds = error.retryAfter ? Math.ceil(error.retryAfter) : null;
    setAiStatus(seconds ? `Too many questions. Retry in ${seconds} seconds.` : 'Too many questions.');
    return;
  }
  const host = ui.el('div', { class: 'ai-inline-error' });
  ui.renderErrorState(host, error, {
    describe: api.describeApiError,
    onRetry: retry,
    headingTag: 'h3',
  });
  region.append(host);
  setAiStatus('The assistant request did not succeed. See the message on this page.');
}

function aiUnavailableNode() {
  return ui.el('div', { class: 'state-panel state-panel--empty ai-inline-state' },
    ui.el('h3', { class: 'state-panel__title', text: 'AI Patient unavailable' }),
    ui.el('p', {
      class: 'state-panel__text',
      text: 'AI Patient is switched off or unreachable in this deployment. It runs without a language model unless one is configured, so patient-scoped answers can be unavailable. Everything else on this page keeps working, and you can try again later.',
    }),
  );
}

function aiRateLimitedNode(error) {
  const seconds = error && error.retryAfter ? Math.ceil(error.retryAfter) : null;
  return ui.el('div', { class: 'state-panel state-panel--empty ai-inline-state' },
    ui.el('h3', { class: 'state-panel__title', text: 'Too many questions' }),
    ui.el('p', {
      class: 'state-panel__text',
      text: seconds
        ? `You have asked too many questions in a short time. Please retry in ${seconds} seconds.`
        : 'You have asked too many questions in a short time. Please wait a moment and try again.',
    }),
  );
}

async function stopPatientGeneration() {
  if (aiRequest.controller) {
    aiRequest.controller.abort();
    return;
  }
  const active = activePatientPendingJobs();
  if (active.length === 0 || state.stoppingAiJobs) return;
  state.stoppingAiJobs = true;
  const stop = document.getElementById('ai-stop');
  if (stop) stop.disabled = true;
  setAiStatus(i18n.t('Stopping the response…'));
  let stopFailed = false;
  let hadCompleted = false;
  try {
    const results = await Promise.all(active.map(async (entry) => {
      try {
        return { entry, result: await aiJobs.cancelJob(entry.job.id) };
      } catch (error) {
        return { entry, error };
      }
    }));
    const removedIds = new Set();
    const failedJobs = [];
    for (const item of results) {
      const result = item.result;
      if (!result) {
        stopFailed = true;
        continue;
      }
      if (result.status === 'failed' && result.error && result.error.code === 'cancelled') {
        removedIds.add(String(item.entry.job.id));
        state.aiStopped = [...state.aiStopped, {
          question: item.entry.question,
          fromVoice: Boolean(item.entry.fromVoice),
          meta: item.entry.meta || null,
          at: item.entry.userAt || new Date().toISOString(),
        }];
      } else if (result.status === 'completed') {
        removedIds.add(String(item.entry.job.id));
        hadCompleted = true;
        try {
          const detail = await aiJobs.fetchJob(result.id);
          appendCompletedJobTurn(detail);
        } catch {
          // The transcript refresh below still shows the completed exchange.
        }
      } else if (result.status === 'failed') {
        removedIds.add(String(item.entry.job.id));
        failedJobs.push(result);
      } else {
        stopFailed = true;
      }
    }
    if (removedIds.size > 0) {
      state.aiPendingJobs = state.aiPendingJobs.filter(
        (entry) => !removedIds.has(String(entry.job.id)),
      );
      renderAiTranscript();
      const region = document.getElementById('ai-response-region');
      for (const job of failedJobs) {
        stopFailed = true;
        if (!region) continue;
        region.append(ui.el('div', { class: 'state-panel state-panel--empty', role: 'alert' },
          ui.el('h3', { class: 'state-panel__title', text: 'AI Patient request failed' }),
          ui.el('p', {
            class: 'state-panel__text',
            text: (job.error && job.error.message) || i18n.t('The request did not complete. Please try again.'),
          }),
        ));
      }
      scrollChatToBottom();
      if (hadCompleted) {
        collapseSuggestionsAfterFirstTurn();
        setAiStatus('Answer received.');
      } else if (failedJobs.length === 0) {
        setAiStatus('Request stopped.');
      }
    }
  } finally {
    state.stoppingAiJobs = false;
    if (stop) stop.disabled = false;
    syncQuestionCounter();
  }
  if (stopFailed) {
    ui.showGlobalBanner({
      tone: 'danger',
      message: i18n.t('Could not stop the response. Please try again.'),
    });
  }
}

async function askAssistant({
  questionOverride = null,
  fromRetry = false,
  source = null,
  voiceMeta = null,
} = {}) {
  // Lock before the first await: a double click/Enter must never submit twice.
  if (aiRequest.controller) return;

  const input = document.getElementById('ai-question');
  const region = document.getElementById('ai-response-region');
  const submit = document.getElementById('ai-submit');
  const cancel = document.getElementById('ai-stop');
  const fromInput = questionOverride == null;
  const rawQuestion = questionOverride != null
    ? questionOverride
    : (input ? input.value : '');
  const question = String(rawQuestion || '').trim();
  const clearSentComposer = () => {
    // A question that came from the field belongs to the sent turn; clear it so
    // the doctor never mistakes it for an unsent draft. Override actions
    // (Summarize this patient) intentionally leave an unrelated draft alone.
    if (!fromInput || !input) return;
    input.value = '';
    syncQuestionCounter();
    syncSendButton();
  };

  if (patientVoice.input && patientVoice.input.isBusy()) {
    setAiStatus('Finish or cancel the voice recording first.');
    return;
  }
  if (!question || question.length > QUESTION_MAX) {
    syncQuestionCounter();
    return;
  }
  if (patientSuggestionsExpanded) {
    patientSuggestionsExpanded = false;
    renderQuickActions();
  }

  // A voice transcript is sent as voice only while the reviewed text is
  // unchanged; any edit (or a retry after an error) keeps the ordinary typed
  // contract. The doctor always confirms with the explicit Send action.
  const pendingVoice = !fromRetry
    && patientVoice.pending
    && !patientVoice.edited
    && Boolean(input)
    && input.value.trim() === patientVoice.pendingText.trim();
  const fromVoice = source === 'voice' || pendingVoice;
  const meta = voiceMeta || (fromVoice ? patientVoice.meta : null);
  const previousRequest = aiRequest.last;
  const userAt = (fromRetry && previousRequest && previousRequest.userAt)
    ? previousRequest.userAt
    : new Date().toISOString();

  const help = document.getElementById('ai-voice-help');
  if (help) help.hidden = true;
  if (patientVoice.input) patientVoice.input.setDisabled(true);

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  aiRequest.controller = controller;
  aiRequest.last = { question, fromVoice, meta, userAt };
  aiRequest.following = true;

  if (!fromRetry) {
    appendUserTurn(region, question, { fromVoice, meta, at: userAt });
  } else if (region) {
    for (const node of region.querySelectorAll('.ai-inline-error')) removeNode(node);
  }

  const pending = pendingTurnNode();
  if (region) {
    region.setAttribute('aria-busy', 'true');
    region.append(pending);
  }

  // The explicit Send action consumes the pending voice confirmation.
  patientVoice.pending = false;
  patientVoice.edited = false;
  patientVoice.pendingText = '';
  patientVoice.meta = null;

  // Compose is disabled while a request is in flight; the send button is
  // replaced by the inline stop control. The finally block restores both.
  if (submit) {
    submit.disabled = true;
    submit.hidden = true;
  }
  if (input) input.disabled = true;
  if (cancel) cancel.hidden = false;
  syncSendButton();
  setAiStatus('Consulting the assistant\u2026');
  scrollChatToBottom({ force: true });

  try {
    await ensureAiHistory();
    let job = null;
    try {
      job = await aiJobs.createJob({
        question,
        patientId: state.patientId,
        source: fromVoice ? 'voice' : 'typed',
      });
    } catch (jobError) {
      // Compatibility with a backend that predates /ai/jobs. The current
      // deployment always has the endpoint; the sync path remains for older
      // API consumers and local fixtures.
      const jobStatus = jobError instanceof api.ApiError ? jobError.status : 0;
      const endpointMissing = jobStatus === 404 || jobStatus === 0;
      if (!endpointMissing) throw jobError;
    }
    if (job) {
      removeNode(pending);
      state.aiPendingJobs.push({
        job,
        question,
        fromVoice,
        meta,
        userAt,
      });
      if (region) {
        region.append(backgroundPatientPendingNode(job));
        region.setAttribute('aria-busy', 'false');
      }
      setAiStatus('AI Patient is working in the background.');
      aiJobs.notifyAiJobCreated();
      clearSentComposer();
      scrollChatToBottom();
      return;
    }
    const payload = await api.post(
      '/ai/ask',
      {
        patient_id: state.patientId,
        question,
        source: fromVoice ? 'voice' : 'typed',
      },
      controller ? { signal: controller.signal } : undefined,
    );
    removeNode(pending);
    const assistantAt = new Date().toISOString();
    const answerBubble = appendAssistantTurn(region, payload, { at: assistantAt });
    // The failed attempt kept its visible user bubble; its retry is the same
    // turn, so push it to the in-memory transcript exactly once on success.
    state.aiTurns.push({
      question,
      fromVoice,
      meta,
      payload,
      userAt,
      assistantAt,
    });
    collapseSuggestionsAfterFirstTurn();
    recordHistoryEntry(question, payload);
    clearSentComposer();
    scrollAssistantIntoView(answerBubble);
    setAiStatus('Answer received.');
  } catch (error) {
    removeNode(pending);
    if (error && error.name === 'AbortError') {
      if (region) {
        region.append(ui.el('p', {
          class: 'text-muted ai-inline-note',
          text: 'Request stopped. The assistant may still finish saving this answer.',
        }));
      }
      setAiStatus('Request stopped.');
    } else {
      appendInlineError(region, error, () => askAssistant({
        questionOverride: question,
        fromRetry: true,
        source: fromVoice ? 'voice' : 'typed',
        voiceMeta: meta,
      }));
    }
    if (aiRequest.following) scrollChatToBottom();
  } finally {
    if (aiRequest.controller === controller) {
      aiRequest.controller = null;
      if (region) region.removeAttribute('aria-busy');
      if (input) input.disabled = false;
      if (patientVoice.input) patientVoice.input.setDisabled(false);
      syncQuestionCounter();
    }
  }
}
