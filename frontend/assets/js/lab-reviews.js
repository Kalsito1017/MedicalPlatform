// ---------------------------------------------------------------------------
// lab-reviews.js — abnormal lab review triage worklist (workflow only).
//   GET  /api/v1/lab-reviews?status=&assigned_to=&flag=&test_code=&from_date=&to_date=&q=&limit=&offset=
//   GET  /api/v1/lab-reviews/doctors
//   POST /api/v1/lab-reviews/{lab_result_id}/acknowledge
//   POST /api/v1/lab-reviews/{lab_result_id}/assign       {doctor_id}
//   POST /api/v1/lab-reviews/{lab_result_id}/follow-up     {reason, due_date}
//   POST /api/v1/lab-reviews/{lab_result_id}/review
// No clinical values are written to logs, storage or audit metadata by this module.
// Bulk actions deliberately call the existing per-result endpoints one after
// another; there is no bulk API.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import * as auth from './auth.js';
import * as commandMenu from './command-menu.js?v=20261109j';
import * as i18n from './i18n.js';
import * as prefetch from './prefetch.js';
import * as toast from './toast.js';
import * as ui from './ui.js';

const PAGE_SIZE = 20;
const FILTER_DEBOUNCE_MS = 250;
const CLINIC_TIMEZONE = 'Europe/Sofia';
const CLINIC_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: CLINIC_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Clinic-local calendar date + 7 days as YYYY-MM-DD (never UTC-shifted). */
export function defaultFollowUpDueDate(now = new Date()) {
  const parts = {};
  for (const part of CLINIC_DATE_FORMAT.formatToParts(now)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const shifted = new Date(Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day) + 7,
  ));
  return [
    shifted.getUTCFullYear(),
    String(shifted.getUTCMonth() + 1).padStart(2, '0'),
    String(shifted.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

const STATUS_LABELS = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  followed_up: 'Follow-up linked',
  reviewed: 'Reviewed',
};

const STATUS_BADGES = {
  open: 'badge badge--neutral lab-review-status lab-review-status--open',
  acknowledged: 'badge badge--info lab-review-status lab-review-status--acknowledged',
  followed_up: 'badge badge--ai lab-review-status lab-review-status--followed-up',
  reviewed: 'badge badge--ok lab-review-status lab-review-status--reviewed',
};

const FOLLOW_UP_STATUS_LABELS = {
  due: 'Due',
  booked: 'Booked',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const TAB_LABELS = {
  active: 'Active',
  open: 'Open',
  acknowledged: 'Acknowledged',
  followed_up: 'Follow-up linked',
  reviewed: 'Reviewed',
  all: 'All',
};

const STATUS_TABS = [
  { status: 'active', tabId: 'lab-review-tab-active', labelId: 'lab-review-tab-label-active', countId: 'lab-review-count-active' },
  { status: 'open', tabId: 'lab-review-tab-open', labelId: 'lab-review-tab-label-open', countId: 'lab-review-count-open' },
  { status: 'acknowledged', tabId: 'lab-review-tab-acknowledged', labelId: 'lab-review-tab-label-acknowledged', countId: 'lab-review-count-acknowledged' },
  { status: 'followed_up', tabId: 'lab-review-tab-followed-up', labelId: 'lab-review-tab-label-followed-up', countId: 'lab-review-count-followed-up' },
  { status: 'reviewed', tabId: 'lab-review-tab-reviewed', labelId: 'lab-review-tab-label-reviewed', countId: 'lab-review-count-reviewed' },
  { status: 'all', tabId: 'lab-review-tab-all', labelId: 'lab-review-tab-label-all', countId: 'lab-review-count-all' },
];

function statusLabel(status) {
  if (status === 'active') {
    return i18n.getLanguage() === 'bg' ? i18n.t('Active lab review status') : i18n.t('Active');
  }
  if (status === 'open') {
    return i18n.getLanguage() === 'bg' ? i18n.t('Open lab review status') : i18n.t('Open');
  }
  return i18n.t(TAB_LABELS[status] || status);
}

const state = {
  me: null,
  items: [],
  total: 0,
  offset: 0,
  status: 'active',
  counts: null,
  doctors: [],
  loading: false,
  loaded: false,
  filterTimer: null,
  loadSeq: 0,
  selected: new Set(),
  expanded: new Set(),
  bulkRunning: false,
};

function canTriage() {
  return auth.hasPermission(state.me, 'labreview:triage');
}

function canSignoff() {
  return auth.hasPermission(state.me, 'labreview:signoff');
}

function setHidden(node, hidden) {
  if (!node) return;
  node.hidden = Boolean(hidden);
  if (hidden) node.setAttribute('hidden', '');
  else node.removeAttribute('hidden');
}

function setDisabled(node, disabled) {
  if (!node) return;
  node.disabled = Boolean(disabled);
  if (disabled) node.setAttribute('disabled', '');
  else node.removeAttribute('disabled');
}

function announce(message) {
  const node = document.getElementById('lab-reviews-status');
  if (!node) return;
  node.textContent = message;
  if (typeof node.focus === 'function') node.focus();
}

function announceError(error) {
  const node = document.getElementById('lab-reviews-status');
  if (!node) return;
  ui.clear(node);
  const info = api.describeApiError(error);
  node.append(ui.el('div', { class: 'alert alert--danger', role: 'alert' },
    ui.el('p', { text: `${info.title}. ${info.message}` }),
  ));
  if (typeof node.focus === 'function') node.focus();
}

function renderPermissionDenied() {
  const body = ui.clear(document.getElementById('page-body'));
  body.append(
    ui.el('div', { class: 'state-panel state-panel--error', role: 'alert' },
      ui.el('h2', { class: 'state-panel__title', text: i18n.t('You do not have permission') }),
      ui.el('p', {
        class: 'state-panel__text',
        text: 'Lab reviews are limited to accounts with the labreview:read permission. Access is enforced server-side.',
      }),
      ui.el('div', { class: 'state-panel__actions' },
        ui.el('a', { class: 'btn btn-primary', href: 'dashboard.html' }, i18n.t('Back to dashboard')),
      ),
    ),
  );
}

function currentQuery() {
  const query = {
    status: state.status,
    flag: document.getElementById('lab-review-flag')?.value || '',
    test_code: document.getElementById('lab-review-test')?.value.trim() || '',
    from_date: document.getElementById('lab-review-from')?.value || '',
    to_date: document.getElementById('lab-review-to')?.value || '',
    q: document.getElementById('lab-review-q')?.value.trim() || '',
    limit: PAGE_SIZE,
    offset: state.offset,
  };
  const assigned = document.getElementById('lab-review-assigned')?.value || '';
  if (assigned === 'me' && state.me && state.me.id) query.assigned_to = state.me.id;
  return query;
}

function countValue(key) {
  const counts = state.counts || {};
  const num = (name) => {
    const value = Number(counts[name]);
    return Number.isFinite(value) ? value : 0;
  };
  const open = num('open');
  const acknowledged = num('acknowledged');
  const followedUp = num('followed_up');
  const reviewed = num('reviewed');
  if (key === 'active') return open + acknowledged + followedUp;
  if (key === 'all') return open + acknowledged + followedUp + reviewed;
  if (key === 'open') return open;
  if (key === 'acknowledged') return acknowledged;
  if (key === 'followed_up') return followedUp;
  if (key === 'reviewed') return reviewed;
  return 0;
}

function renderTabs() {
  for (const tab of STATUS_TABS) {
    const button = document.getElementById(tab.tabId);
    const labelNode = document.getElementById(tab.labelId);
    const countNode = document.getElementById(tab.countId);
    const selected = tab.status === state.status;
    if (labelNode) labelNode.textContent = statusLabel(tab.status);
    if (button) {
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.setAttribute('tabindex', selected ? '0' : '-1');
    }
    if (countNode) countNode.textContent = state.counts ? String(countValue(tab.status)) : '';
  }
}

function activateTab(status, { focus = false } = {}) {
  if (!STATUS_TABS.some((tab) => tab.status === status)) return;
  state.status = status;
  state.offset = 0;
  clearSelection();
  state.expanded.clear();
  renderTabs();
  if (focus) {
    const tab = STATUS_TABS.find((candidate) => candidate.status === status);
    const button = tab ? document.getElementById(tab.tabId) : null;
    if (button && typeof button.focus === 'function') button.focus();
  }
  void loadReviews();
}

function wireTabs() {
  STATUS_TABS.forEach((tab, index) => {
    const button = document.getElementById(tab.tabId);
    if (!button) return;
    button.addEventListener('click', () => {
      activateTab(tab.status);
    });
    button.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = (index + 1) % STATUS_TABS.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + STATUS_TABS.length) % STATUS_TABS.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = STATUS_TABS.length - 1;
      if (next == null) return;
      if (typeof event.preventDefault === 'function') event.preventDefault();
      activateTab(STATUS_TABS[next].status, { focus: true });
    });
  });
  renderTabs();
}

function flagBadge(flag) {
  if (flag !== 'high' && flag !== 'low') return null;
  const arrow = flag === 'high' ? '\u2191' : '\u2193';
  return ui.el('span', { class: `lab-review-flag lab-review-flag--${flag}` },
    ui.el('span', { class: 'lab-review-flag__arrow', 'aria-hidden': 'true' }, `${arrow} `),
    ui.el('span', { class: 'lab-review-flag__word', text: i18n.t(flag === 'high' ? 'High' : 'Low') }),
  );
}

function statusBadge(status) {
  const key = status || 'open';
  return ui.el('span', {
    class: STATUS_BADGES[key] || STATUS_BADGES.open,
    text: statusLabel(key),
  });
}

function resultText(item) {
  if (item.value_num != null) {
    return `${item.value_num}${item.unit ? ` ${item.unit}` : ''}`;
  }
  return item.value_text || i18n.t('Not recorded');
}

function refRangeText(item) {
  if (item.ref_low == null && item.ref_high == null) return i18n.t('No reference range');
  if (item.ref_low != null && item.ref_high != null) return `${item.ref_low} – ${item.ref_high}`;
  if (item.ref_low != null) return `> ${item.ref_low}`;
  return `< ${item.ref_high}`;
}

function changeText(item) {
  if (item.previous_value_num == null) return '';
  const abs = item.change_abs != null ? String(item.change_abs) : '';
  const pct = item.change_pct != null ? ` (${item.change_pct}%)` : '';
  const when = item.previous_collected_at ? ` · ${ui.formatDate(item.previous_collected_at)}` : '';
  return `${i18n.t('Previous')}: ${item.previous_value_num}${when}${abs ? ` · Δ ${abs}${pct}` : ''}`;
}

function followUpCancelled(item) {
  return Boolean(item.follow_up_id && item.follow_up_status === 'cancelled');
}

function updateItem(updated) {
  if (!updated || !updated.lab_result_id) return;
  const index = state.items.findIndex((item) => item.lab_result_id === updated.lab_result_id);
  if (index >= 0) state.items[index] = updated;
}

function patientLink(item) {
  return `patient.html?id=${encodeURIComponent(item.patient_id)}#tab-labs`;
}

async function runAction(item, path, body, button, actionLabel) {
  if (button) ui.setBusy(button, true, 'Working…');
  try {
    const updated = await api.post(path, body || {});
    updateItem(updated);
    await loadReviews();
    announce(`${actionLabel}: ${item.patient_display_name} — ${item.test_name}.`);
  } catch (error) {
    if (button) ui.setBusy(button, false);
    announceError(error);
    toast.showErrorToast(error);
  }
}

function openFollowUpDialog(item) {
  const patient = `${item.patient_display_name} (${item.patient_mrn})`;
  const reasonInput = ui.el('input', {
    id: 'lab-review-followup-reason',
    type: 'text',
    maxlength: '500',
    autocomplete: 'off',
  });
  reasonInput.value = `Review abnormal ${item.test_name} (${item.test_code}) result from ${ui.formatDate(item.collected_at) || 'recorded date'}`;
  const dueInput = ui.el('input', {
    id: 'lab-review-followup-due',
    type: 'date',
  });
  dueInput.value = defaultFollowUpDueDate();
  const errorNode = ui.el('p', { class: 'field-error', id: 'lab-review-followup-error', hidden: true });
  const context = ui.el('div', { class: 'lab-review-followup-context' },
    ui.el('p', { text: patient, 'data-no-i18n': '' }),
    ui.el('p', { class: 'text-muted', text: `${item.test_name} (${item.test_code}) · ${resultText(item)}` }),
  );
  const body = ui.el('div', { class: 'lab-review-followup-form' },
    context,
    ui.el('div', { class: 'field' },
      ui.el('label', { for: 'lab-review-followup-reason', text: i18n.t('Follow-up reason') }),
      reasonInput,
    ),
    ui.el('div', { class: 'field' },
      ui.el('label', { for: 'lab-review-followup-due', text: i18n.t('Due date') }),
      dueInput,
    ),
    errorNode,
  );
  const cancel = ui.el('button', {
    class: 'btn btn-secondary',
    type: 'button',
    onClick: () => close(),
  }, i18n.t('Cancel'));
  const create = ui.el('button', {
    class: 'btn btn-primary',
    id: 'lab-review-followup-create',
    type: 'button',
  }, i18n.t('Create linked follow-up'));
  let close = () => {};
  create.addEventListener('click', async () => {
    errorNode.hidden = true;
    const reason = reasonInput.value.trim();
    const dueDate = dueInput.value;
    if (!reason) {
      errorNode.textContent = i18n.t('Enter a follow-up reason.');
      errorNode.hidden = false;
      reasonInput.focus();
      return;
    }
    if (!dueDate) {
      errorNode.textContent = i18n.t('Choose a due date.');
      errorNode.hidden = false;
      dueInput.focus();
      return;
    }
    ui.setBusy(create, true, 'Creating…');
    try {
      const updated = await api.post(
        `/lab-reviews/${encodeURIComponent(item.lab_result_id)}/follow-up`,
        { reason, due_date: dueDate },
      );
      updateItem(updated);
      close();
      await loadReviews();
      announce(`${i18n.t('Follow-up linked')}: ${item.patient_display_name} — ${item.test_name}.`);
    } catch (error) {
      ui.setBusy(create, false);
      const info = api.describeApiError(error);
      errorNode.textContent = info.message;
      errorNode.hidden = false;
      toast.showErrorToast(error);
    }
  });
  const handle = ui.openDialog({
    title: i18n.t('Create linked follow-up'),
    bodyNodes: [body],
    actionNodes: [cancel, create],
  });
  close = handle.close;
}

function renderActions(item) {
  const actions = ui.el('div', { class: 'lab-review-details__actions' });
  if (canTriage() && item.review_status !== 'reviewed') {
    if (!item.acknowledged_at) {
      const ack = ui.el('button', {
        class: 'btn btn-secondary btn-sm hit-slop lab-review-action',
        type: 'button',
        'data-action': 'acknowledge',
        'aria-label': `${i18n.t('Acknowledge')} ${item.flag || ''} ${item.test_name} ${i18n.t('result for')} ${item.patient_display_name}`.trim(),
      }, i18n.t('Acknowledge'));
      ack.addEventListener('click', () => {
        void runAction(
          item,
          `/lab-reviews/${encodeURIComponent(item.lab_result_id)}/acknowledge`,
          {},
          ack,
          i18n.t('Acknowledged'),
        );
      });
      actions.append(ack);
    }
    if (state.doctors.length > 0) {
      const select = ui.el('select', {
        class: 'lab-review-assign-select',
        'aria-label': `${i18n.t('Assign doctor for')} ${item.test_name} ${i18n.t('result for')} ${item.patient_display_name}`,
      });
      select.append(ui.el('option', { value: '', text: i18n.t('Choose doctor') }));
      for (const doctor of state.doctors) {
        select.append(ui.el('option', { value: doctor.id, text: doctor.display_name, 'data-no-i18n': '' }));
      }
      select.value = item.assigned_to || '';
      const assign = ui.el('button', {
        class: 'btn btn-secondary btn-sm hit-slop lab-review-action',
        type: 'button',
        'data-action': 'assign',
        'aria-label': `${i18n.t('Assign')} ${item.test_name} ${i18n.t('result for')} ${item.patient_display_name}`,
      }, i18n.t('Assign'));
      assign.addEventListener('click', () => {
        if (!select.value) {
          announce(i18n.t('Select a doctor first.'));
          select.focus();
          return;
        }
        void runAction(
          item,
          `/lab-reviews/${encodeURIComponent(item.lab_result_id)}/assign`,
          { doctor_id: select.value },
          assign,
          i18n.t('Assigned'),
        );
      });
      actions.append(ui.el('div', { class: 'lab-review-assign-group' }, select, assign));
    }
    const linkedActive = Boolean(
      item.follow_up_id && item.follow_up_status && item.follow_up_status !== 'cancelled',
    );
    if (!linkedActive) {
      const label = item.follow_up_id ? i18n.t('Link new follow-up') : i18n.t('Create linked follow-up');
      const followUp = ui.el('button', {
        class: 'btn btn-secondary btn-sm hit-slop lab-review-action',
        type: 'button',
        'data-action': 'follow-up',
        'aria-label': `${label} ${i18n.t('for')} ${item.patient_display_name} ${item.test_name}`,
      }, label);
      followUp.addEventListener('click', () => openFollowUpDialog(item));
      actions.append(followUp);
    }
  }
  if (canSignoff() && item.review_status !== 'reviewed') {
    const linkedActive = Boolean(
      item.follow_up_id && item.follow_up_status && item.follow_up_status !== 'cancelled',
    );
    const reviewLabel = i18n.t('Mark reviewed');
    const reasonId = `lab-review-review-reason-${item.lab_result_id}`;
    const reason = linkedActive
      ? ''
      : (followUpCancelled(item)
        ? i18n.t('The linked follow-up is cancelled; link a new follow-up first.')
        : i18n.t('Create a linked follow-up before marking reviewed.'));
    const review = ui.el('button', {
      class: 'btn btn-primary btn-sm hit-slop lab-review-action',
      type: 'button',
      'data-action': 'review',
      disabled: !linkedActive,
      title: linkedActive ? i18n.t('Mark this lab result reviewed.') : reason,
      'aria-label': `${reviewLabel} ${item.test_name} ${i18n.t('result for')} ${item.patient_display_name}`,
      'aria-describedby': linkedActive ? null : reasonId,
    }, reviewLabel);
    if (linkedActive) {
      review.addEventListener('click', () => {
        void runAction(
          item,
          `/lab-reviews/${encodeURIComponent(item.lab_result_id)}/review`,
          {},
          review,
          i18n.t('Reviewed'),
        );
      });
    }
    const group = ui.el('div', { class: 'lab-review-review-group' }, review);
    if (reason) {
      group.append(ui.el('p', { class: 'lab-review-action-reason', id: reasonId, text: reason }));
    }
    actions.append(group);
  }
  actions.append(ui.el('a', {
    class: 'btn btn-ghost btn-sm',
    href: patientLink(item),
  }, i18n.t('Open patient')));
  return actions;
}

function renderDetails(item) {
  const wrap = ui.el('div', { class: 'lab-review-details' });
  const list = ui.el('dl', { class: 'lab-review-details__dl' });
  const addDetail = (label, value, { noI18n = false } = {}) => {
    if (value == null || value === '') return;
    const dd = ui.el('dd');
    if (value && value.nodeType) {
      dd.append(value);
    } else if (noI18n) {
      dd.append(ui.el('span', { 'data-no-i18n': '', text: String(value) }));
    } else {
      dd.append(document.createTextNode(String(value)));
    }
    list.append(ui.el('div', { class: 'lab-review-details__item' },
      ui.el('dt', { text: label }),
      dd,
    ));
  };
  addDetail(i18n.t('Test'), `${item.test_name} (${item.test_code})`, { noI18n: true });
  addDetail(i18n.t('Collected'), ui.formatDateTime(item.collected_at) || i18n.t('Not recorded'), { noI18n: true });
  const change = changeText(item);
  if (change) addDetail(i18n.t('Change'), change);
  addDetail(i18n.t('Assigned to'), item.assigned_to_display_name || i18n.t('Unassigned'), {
    noI18n: Boolean(item.assigned_to_display_name),
  });
  if (item.follow_up_id) {
    const followUpStatus = FOLLOW_UP_STATUS_LABELS[item.follow_up_status]
      ? i18n.t(FOLLOW_UP_STATUS_LABELS[item.follow_up_status])
      : i18n.t(STATUS_LABELS[item.follow_up_status] || item.follow_up_status || 'Follow-up linked');
    const followUp = ui.el('a', {
      href: `patient.html?id=${encodeURIComponent(item.patient_id)}#tab-followups`,
      text: `${followUpStatus}${item.follow_up_due_date ? ` · ${i18n.t('Due date')}: ${ui.formatDate(item.follow_up_due_date)}` : ''}`,
    });
    addDetail(i18n.t('Follow-up'), followUp);
  }
  if (item.reviewed_at) {
    addDetail(i18n.t('Reviewed'), ui.formatDateTime(item.reviewed_at), { noI18n: true });
  }
  wrap.append(list);
  if (followUpCancelled(item)) {
    wrap.append(ui.el('p', {
      class: 'lab-review-details__warning',
      role: 'status',
      text: i18n.t('Follow-up cancelled — action needed'),
    }));
  }
  wrap.append(renderActions(item));
  return wrap;
}

function renderRow(item, columnCount) {
  const id = String(item.lab_result_id);
  const detailsId = `lab-review-details-${id}`;
  const row = ui.el('tr', { class: 'lab-review-row', 'data-lab-result-id': id });
  const cells = [];

  if (canTriage()) {
    const checkbox = ui.el('input', {
      type: 'checkbox',
      class: 'lab-review-checkbox hit-slop',
      'data-lab-result-id': id,
      'aria-label': i18n.t('Select result for {patient} {test}', {
        patient: item.patient_display_name,
        test: item.test_name,
      }),
    });
    checkbox.checked = state.selected.has(id);
    setDisabled(checkbox, state.bulkRunning);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selected.add(id);
      else state.selected.delete(id);
      syncSelectionControls();
      renderBulkBar();
    });
    cells.push(ui.el('td', {
      class: 'lab-review-cell lab-review-cell--select',
      'data-label': i18n.t('Select'),
    }, ui.el('label', { class: 'lab-review-check' }, checkbox)));
  }

  cells.push(ui.el('td', {
    class: 'lab-review-cell lab-review-cell--patient',
    'data-label': i18n.t('Patient'),
  },
    ui.el('div', { class: 'lab-review-cell-stack', 'data-no-i18n': '' },
      ui.el('span', { class: 'lab-review-cell-primary' },
        ui.el('a', { href: patientLink(item) }, item.patient_display_name),
      ),
      ui.el('span', { class: 'lab-review-cell-secondary mono', text: item.patient_mrn }),
    ),
  ));

  cells.push(ui.el('td', {
    class: 'lab-review-cell lab-review-cell--test',
    'data-label': i18n.t('Test'),
  },
    ui.el('div', { class: 'lab-review-cell-stack', 'data-no-i18n': '' },
      ui.el('span', { class: 'lab-review-cell-primary', text: item.test_name }),
      ui.el('span', { class: 'lab-review-cell-secondary mono', text: item.test_code }),
    ),
  ));

  const valueNode = ui.el('strong', {
    class: 'lab-review-result__value',
    'data-no-i18n': '',
    text: item.value_num != null
      ? String(item.value_num)
      : (item.value_text != null && item.value_text !== '' ? item.value_text : i18n.t('Not recorded')),
  });
  cells.push(ui.el('td', {
    class: 'lab-review-cell lab-review-cell--result',
    'data-label': i18n.t('Result'),
  },
    ui.el('div', { class: 'lab-review-result' },
      flagBadge(item.flag),
      valueNode,
      item.unit ? ui.el('span', { class: 'lab-review-result__unit', 'data-no-i18n': '', text: item.unit }) : null,
    ),
  ));

  cells.push(ui.el('td', {
    class: 'lab-review-cell lab-review-cell--reference',
    'data-label': i18n.t('Reference range'),
    text: refRangeText(item),
  }));

  cells.push(ui.el('td', {
    class: 'lab-review-cell lab-review-cell--collected',
    'data-label': i18n.t('Collected'),
    text: ui.formatDate(item.collected_at) || i18n.t('Not recorded'),
  }));

  cells.push(ui.el('td', {
    class: 'lab-review-cell lab-review-cell--assignee',
    'data-label': i18n.t('Assignee'),
  }, ui.el('span', {
    'data-no-i18n': item.assigned_to_display_name ? '' : null,
    text: item.assigned_to_display_name || i18n.t('Unassigned'),
  })));

  const statusCellContent = ui.el('div', { class: 'lab-review-cell-stack' },
    statusBadge(item.review_status),
  );
  if (followUpCancelled(item)) {
    statusCellContent.append(ui.el('span', {
      class: 'lab-review-warning-marker',
      text: i18n.t('Follow-up cancelled — action needed'),
    }));
  }
  cells.push(ui.el('td', {
    class: 'lab-review-cell lab-review-cell--status',
    'data-label': i18n.t('Status'),
  }, statusCellContent));

  const detailsRow = ui.el('tr', { class: 'lab-review-details-row', id: detailsId });
  detailsRow.append(ui.el('td', {
    class: 'lab-review-details-cell',
    colspan: String(columnCount),
  }, renderDetails(item)));
  let expanded = state.expanded.has(id);
  setHidden(detailsRow, !expanded);

  const toggleLabel = ui.el('span', { class: 'lab-review-details-toggle__label' });
  const toggle = ui.el('button', {
    class: 'btn btn-ghost btn-sm hit-slop lab-review-details-toggle',
    type: 'button',
    'data-action': 'details',
    'data-lab-result-id': id,
    'aria-controls': detailsId,
    'aria-expanded': expanded ? 'true' : 'false',
  }, toggleLabel, ui.icon('chevronDown', 'icon--sm'));
  const refreshToggle = () => {
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    toggle.setAttribute('aria-label', i18n.t(
      expanded ? 'Hide details for {patient} {test}' : 'Details for {patient} {test}',
      { patient: item.patient_display_name, test: item.test_name },
    ));
    toggleLabel.textContent = i18n.t(expanded ? 'Hide details' : 'Details');
    setHidden(detailsRow, !expanded);
  };
  refreshToggle();
  toggle.addEventListener('click', () => {
    expanded = !expanded;
    if (expanded) state.expanded.add(id);
    else state.expanded.delete(id);
    refreshToggle();
  });
  cells.push(ui.el('td', {
    class: 'lab-review-cell lab-review-cell--details',
    'data-label': i18n.t('Details'),
  }, toggle));

  for (const cell of cells) row.append(cell);
  return { row, detailsRow };
}

function renderTable() {
  const headers = [];
  if (canTriage()) headers.push({ key: 'select', label: 'Select' });
  headers.push(
    { key: 'patient', label: 'Patient' },
    { key: 'test', label: 'Test' },
    { key: 'result', label: 'Result' },
    { key: 'reference', label: 'Reference range' },
    { key: 'collected', label: 'Collected' },
    { key: 'assignee', label: 'Assignee' },
    { key: 'status', label: 'Status' },
    { key: 'details', label: 'Details' },
  );
  const headerCells = headers.map((column) => {
    const th = ui.el('th', {
      scope: 'col',
      class: `lab-review-cell lab-review-cell--${column.key}`,
    });
    if (column.key === 'select') {
      const selectAll = ui.el('input', {
        type: 'checkbox',
        id: 'lab-review-select-all',
        class: 'lab-review-checkbox hit-slop',
        'aria-label': i18n.t('Select all results on this page'),
        onChange: () => onSelectAllChange(selectAll),
      });
      th.append(
        ui.el('label', { class: 'lab-review-check' }, selectAll),
        ui.el('span', { class: 'visually-hidden', text: i18n.t('Select') }),
      );
    } else {
      th.append(document.createTextNode(i18n.t(column.label)));
    }
    return th;
  });

  const table = ui.el('table', { class: 'table table-stack lab-review-table' },
    ui.el('thead', {}, ui.el('tr', {}, headerCells)),
    ui.el('tbody', {}, state.items.flatMap((item) => {
      const { row, detailsRow } = renderRow(item, headers.length);
      return [row, detailsRow];
    })),
  );
  return ui.el('div', {
    class: 'table-scroll',
    role: 'region',
    'aria-label': i18n.t('Abnormal lab results'),
    tabindex: '0',
  }, table);
}

function renderResults() {
  const region = document.getElementById('lab-reviews-region');
  if (!region) return;
  ui.clear(region);
  const paginationHost = document.getElementById('lab-reviews-pagination');
  if (paginationHost) ui.clear(paginationHost);
  if (state.items.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No lab results to review',
      message: 'No abnormal lab results match these filters.',
      headingTag: 'h3',
    });
  } else {
    region.append(renderTable());
  }
  if (paginationHost) {
    ui.renderPagination(paginationHost, {
      total: state.total,
      limit: PAGE_SIZE,
      offset: state.offset,
      count: state.items.length,
      itemLabel: 'lab results',
      onChange: (nextOffset) => {
        state.offset = nextOffset;
        clearSelection();
        state.expanded.clear();
        void loadReviews();
      },
    });
  }
  renderTabs();
  renderBulkBar();
  syncSelectionControls();
}

function pageIds() {
  return new Set(state.items.map((item) => String(item.lab_result_id)));
}

function pruneSelection() {
  const ids = pageIds();
  for (const id of Array.from(state.selected)) {
    if (!ids.has(id)) state.selected.delete(id);
  }
  for (const id of Array.from(state.expanded)) {
    if (!ids.has(id)) state.expanded.delete(id);
  }
}

function clearSelection() {
  state.selected.clear();
  renderBulkBar();
  syncSelectionControls();
}

function syncSelectionControls() {
  const boxes = document.querySelectorAll('.lab-review-checkbox');
  const ids = pageIds();
  const selectedOnPage = state.items.filter((item) => state.selected.has(String(item.lab_result_id))).length;
  for (const box of boxes) {
    const id = box.getAttribute('data-lab-result-id');
    if (id) {
      box.checked = state.selected.has(String(id));
      setDisabled(box, state.bulkRunning);
      continue;
    }
    if (box.id === 'lab-review-select-all') {
      box.checked = ids.size > 0 && selectedOnPage === ids.size;
      box.indeterminate = selectedOnPage > 0 && selectedOnPage < ids.size;
      setDisabled(box, state.bulkRunning || ids.size === 0);
    }
  }
}

function onSelectAllChange(selectAll) {
  const ids = state.items.map((item) => String(item.lab_result_id));
  if (selectAll.checked) {
    for (const id of ids) state.selected.add(id);
  } else {
    for (const id of ids) state.selected.delete(id);
  }
  syncSelectionControls();
  renderBulkBar();
}

function populateBulkDoctors() {
  const select = document.getElementById('lab-review-bulk-doctor');
  if (!select) return;
  const previous = select.value;
  ui.clear(select);
  select.append(ui.el('option', { value: '', text: i18n.t('Choose doctor') }));
  for (const doctor of state.doctors) {
    select.append(ui.el('option', {
      value: doctor.id,
      text: doctor.display_name,
      'data-no-i18n': '',
    }));
  }
  select.value = state.doctors.some((doctor) => String(doctor.id) === String(previous)) ? previous : '';
}

function renderBulkBar() {
  const bulk = document.getElementById('lab-review-bulk');
  if (!bulk) return;
  const countNode = document.getElementById('lab-review-bulk-count');
  const ack = document.getElementById('lab-review-bulk-ack');
  const doctorSelect = document.getElementById('lab-review-bulk-doctor');
  const assign = document.getElementById('lab-review-bulk-assign');
  const clear = document.getElementById('lab-review-bulk-clear');
  const show = canTriage() && state.selected.size > 0;
  setHidden(bulk, !show);
  if (countNode) {
    countNode.textContent = i18n.t('{count} selected', { count: state.selected.size });
  }
  const running = state.bulkRunning;
  setDisabled(ack, running);
  setDisabled(doctorSelect, running);
  setDisabled(assign, running);
  setDisabled(clear, running);
}

function eligibleItems(kind) {
  return state.items.filter((item) => {
    if (!state.selected.has(String(item.lab_result_id))) return false;
    if (item.review_status === 'reviewed') return false;
    if (kind === 'ack' && (item.acknowledged_at || item.review_status === 'acknowledged')) return false;
    return true;
  });
}

async function executeBulk(kind, eligible, doctorId) {
  state.bulkRunning = true;
  renderBulkBar();
  syncSelectionControls();
  let succeeded = 0;
  let failed = 0;
  let firstError = null;
  const eligibleIds = new Set(eligible.map((item) => String(item.lab_result_id)));
  try {
    for (const item of eligible) {
      const id = String(item.lab_result_id);
      try {
        const updated = kind === 'ack'
          ? await api.post(`/lab-reviews/${encodeURIComponent(id)}/acknowledge`, {})
          : await api.post(`/lab-reviews/${encodeURIComponent(id)}/assign`, { doctor_id: doctorId });
        succeeded += 1;
        state.selected.delete(id);
        updateItem(updated);
      } catch (error) {
        failed += 1;
        if (!firstError) firstError = error;
        const status = Number(error && error.status);
        if (status === 401 || status === 403) break;
      }
    }
  } finally {
    state.bulkRunning = false;
  }
  for (const id of Array.from(state.selected)) {
    if (!eligibleIds.has(id)) state.selected.delete(id);
  }
  await loadReviews();
  announce(i18n.t('Bulk update finished: {succeeded} succeeded, {failed} failed.', {
    succeeded,
    failed,
  }));
  if (firstError) toast.showErrorToast(firstError);
  renderBulkBar();
  syncSelectionControls();
}

async function bulkAcknowledge() {
  if (!canTriage() || state.bulkRunning) return;
  const eligible = eligibleItems('ack');
  if (eligible.length === 0) {
    announce(i18n.t('No eligible results selected.'));
    return;
  }
  const patients = new Set(eligible.map((item) => String(item.patient_id))).size;
  const confirmed = await ui.confirmDialog({
    title: i18n.t('Acknowledge selected results?'),
    message: i18n.t('Lab results to acknowledge: {results}. Patients affected: {patients}.', {
      results: eligible.length,
      patients,
    }),
    confirmLabel: i18n.t('Acknowledge'),
    cancelLabel: i18n.t('Cancel'),
  });
  if (!confirmed) return;
  await executeBulk('ack', eligible, null);
}

async function bulkAssign() {
  if (!canTriage() || state.bulkRunning) return;
  const select = document.getElementById('lab-review-bulk-doctor');
  const doctorId = select ? select.value : '';
  if (!doctorId) {
    announce(i18n.t('Select a doctor first.'));
    if (select && typeof select.focus === 'function') select.focus();
    return;
  }
  const eligible = eligibleItems('assign');
  if (eligible.length === 0) {
    announce(i18n.t('No eligible results selected.'));
    return;
  }
  const patients = new Set(eligible.map((item) => String(item.patient_id))).size;
  const confirmed = await ui.confirmDialog({
    title: i18n.t('Assign selected results?'),
    message: i18n.t('Lab results to assign: {results}. Patients affected: {patients}.', {
      results: eligible.length,
      patients,
    }),
    confirmLabel: i18n.t('Assign'),
    cancelLabel: i18n.t('Cancel'),
  });
  if (!confirmed) return;
  await executeBulk('assign', eligible, doctorId);
}

function wireBulk() {
  document.getElementById('lab-review-bulk-ack')?.addEventListener('click', () => {
    void bulkAcknowledge();
  });
  document.getElementById('lab-review-bulk-assign')?.addEventListener('click', () => {
    void bulkAssign();
  });
  document.getElementById('lab-review-bulk-clear')?.addEventListener('click', () => {
    if (state.bulkRunning) return;
    clearSelection();
  });
}

async function loadDoctors() {
  if (!auth.hasPermission(state.me, 'labreview:read')) return;
  try {
    const payload = await api.get('/lab-reviews/doctors');
    state.doctors = Array.isArray(payload && payload.items) ? payload.items : [];
  } catch {
    state.doctors = [];
  }
  populateBulkDoctors();
}

async function loadReviews() {
  const region = document.getElementById('lab-reviews-region');
  if (!region) return;
  if (!state.items.length) {
    ui.renderLoading(region, { label: 'Loading lab reviews', rows: 4 });
  }
  const query = currentQuery();
  const seq = ++state.loadSeq;
  state.loading = true;
  try {
    const data = await api.get('/lab-reviews', query);
    if (seq !== state.loadSeq) return;
    state.items = Array.isArray(data && data.items) ? data.items : [];
    state.total = Number.isFinite(Number(data && data.total)) ? Number(data.total) : state.items.length;
    state.counts = data && data.counts ? data.counts : null;
    state.loading = false;
    state.loaded = true;
    pruneSelection();
    renderResults();
  } catch (error) {
    if (seq !== state.loadSeq) return;
    state.loading = false;
    state.loaded = true;
    ui.renderErrorState(region, error, {
      describe: api.describeApiError,
      onRetry: () => loadReviews(),
      headingTag: 'h3',
    });
  }
}

function clearFilterFields() {
  for (const id of [
    'lab-review-assigned',
    'lab-review-flag',
    'lab-review-test',
    'lab-review-from',
    'lab-review-to',
    'lab-review-q',
  ]) {
    const node = document.getElementById(id);
    if (node) node.value = '';
  }
}

function wireFilters() {
  const form = document.getElementById('lab-review-filter-form');
  const clear = document.getElementById('lab-review-clear');
  const apply = document.getElementById('lab-review-apply');
  const cancelFilterTimer = () => {
    if (state.filterTimer) {
      clearTimeout(state.filterTimer);
      state.filterTimer = null;
    }
  };
  const refreshForFilters = () => {
    cancelFilterTimer();
    state.offset = 0;
    clearSelection();
    state.expanded.clear();
    void loadReviews();
  };
  const scheduleFilterRefresh = () => {
    cancelFilterTimer();
    const timer = setTimeout(() => {
      state.filterTimer = null;
      state.offset = 0;
      clearSelection();
      state.expanded.clear();
      void loadReviews();
    }, FILTER_DEBOUNCE_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    state.filterTimer = timer;
  };
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      refreshForFilters();
    });
  }
  if (apply) {
    apply.addEventListener('click', (event) => {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      refreshForFilters();
    });
  }
  for (const id of [
    'lab-review-assigned',
    'lab-review-flag',
    'lab-review-from',
    'lab-review-to',
  ]) {
    document.getElementById(id)?.addEventListener('change', refreshForFilters);
  }
  for (const id of ['lab-review-test', 'lab-review-q']) {
    const input = document.getElementById(id);
    if (!input) continue;
    input.addEventListener('input', scheduleFilterRefresh);
    input.addEventListener('change', refreshForFilters);
  }
  if (clear) {
    clear.addEventListener('click', () => {
      cancelFilterTimer();
      clearFilterFields();
      state.status = 'active';
      state.offset = 0;
      clearSelection();
      state.expanded.clear();
      renderTabs();
      void loadReviews();
    });
  }
  document.getElementById('lab-reviews-refresh')?.addEventListener('click', () => {
    cancelFilterTimer();
    void loadReviews();
  });
}

ui.onReady(async () => {
  ui.setRetryHandler(() => window.location.reload());
  prefetch.warmModules(['assets/js/patient.js']);
  try {
    const user = await auth.initAuthChrome({ active: 'lab-reviews' });
    if (!user) return;
    commandMenu.initCommandMenu({ user });
    if (!auth.hasPermission(user, 'labreview:read')) {
      renderPermissionDenied();
      return;
    }
    state.me = user;
    const loading = document.getElementById('lab-reviews-loading');
    if (loading) setHidden(loading, true);
    wireTabs();
    wireBulk();
    wireFilters();
    document.addEventListener('medicore:languagechange', () => {
      if (!state.loaded) return;
      renderTabs();
      renderResults();
      populateBulkDoctors();
      renderBulkBar();
      syncSelectionControls();
    });
    await loadDoctors();
    await loadReviews();
  } catch (error) {
    ui.renderErrorState(document.getElementById('page-body'), error, {
      describe: api.describeApiError,
      onRetry: () => window.location.reload(),
    });
  }
});
