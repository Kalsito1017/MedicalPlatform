// ---------------------------------------------------------------------------
// lab-reviews.js — abnormal lab review inbox (workflow triage only).
//   GET  /api/v1/lab-reviews?status=&assigned_to=&flag=&test_code=&from_date=&to_date=&q=&limit=&offset=
//   GET  /api/v1/lab-reviews/doctors
//   POST /api/v1/lab-reviews/{lab_result_id}/acknowledge
//   POST /api/v1/lab-reviews/{lab_result_id}/assign       {doctor_id}
//   POST /api/v1/lab-reviews/{lab_result_id}/follow-up     {reason, due_date}
//   POST /api/v1/lab-reviews/{lab_result_id}/review
// No clinical values are written to logs, storage or audit metadata by this module.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import * as auth from './auth.js';
import * as cache from './cache.js';
import * as commandMenu from './command-menu.js?v=20261109j';
import * as i18n from './i18n.js';
import * as prefetch from './prefetch.js';
import * as toast from './toast.js';
import * as ui from './ui.js';

const PAGE_SIZE = 20;
const STATUS_LABELS = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  followed_up: 'Follow-up linked',
  reviewed: 'Reviewed',
};
const STATUS_BADGES = {
  open: 'badge--warn',
  acknowledged: 'badge--info',
  followed_up: 'badge--info',
  reviewed: 'badge--ok',
};

const state = {
  me: null,
  items: [],
  total: 0,
  offset: 0,
  counts: null,
  doctors: [],
  loading: false,
};

function canTriage() {
  return auth.hasPermission(state.me, 'labreview:triage');
}

function canSignoff() {
  return auth.hasPermission(state.me, 'labreview:signoff');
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
    status: document.getElementById('lab-review-status')?.value || 'active',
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

function flagBadge(flag) {
  if (flag === 'high') return ui.el('span', { class: 'badge badge--warn', text: i18n.t('High') });
  if (flag === 'low') return ui.el('span', { class: 'badge badge--warn', text: i18n.t('Low') });
  return null;
}

function statusBadge(status) {
  const key = status || 'open';
  return ui.el('span', {
    class: `badge ${STATUS_BADGES[key] || 'badge--neutral'}`,
    text: i18n.t(STATUS_LABELS[key] || key),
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

function renderCounts() {
  const node = document.getElementById('lab-review-counts');
  if (!node) return;
  const counts = state.counts || {};
  node.textContent = [
    `${i18n.t('Open')}: ${counts.open ?? 0}`,
    `${i18n.t('Acknowledged')}: ${counts.acknowledged ?? 0}`,
    `${i18n.t('Follow-up linked')}: ${counts.followed_up ?? 0}`,
    `${i18n.t('Reviewed')}: ${counts.reviewed ?? 0}`,
  ].join(' · ');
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
  const due = new Date();
  due.setDate(due.getDate() + 7);
  dueInput.value = due.toISOString().slice(0, 10);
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

function renderCard(item) {
  const titleId = `lab-review-${item.lab_result_id}-title`;
  const heading = ui.el('div', { class: 'lab-review-card__head' },
    ui.el('div', { class: 'lab-review-card__title' },
      ui.el('h3', { id: titleId },
        ui.el('a', { href: patientLink(item) }, item.patient_display_name),
      ),
      ui.el('span', { class: 'mono', text: item.patient_mrn, 'data-no-i18n': '' }),
      flagBadge(item.flag),
    ),
    statusBadge(item.review_status),
  );
  const resultLine = ui.el('div', { class: 'lab-review-card__result' },
    ui.el('strong', { text: `${resultText(item)}` }),
    ui.el('span', { class: 'text-muted', text: `${i18n.t('Reference')}: ${refRangeText(item)}` }),
    item.follow_up_reason ? null : null,
  );
  const details = ui.el('dl', { class: 'lab-review-card__details' });
  const addDetail = (label, value) => {
    if (value == null || value === '') return;
    details.append(
      ui.el('dt', { text: label }),
      ui.el('dd', {}, value && value.nodeType ? value : String(value)),
    );
  };
  addDetail(i18n.t('Test'), `${item.test_name} (${item.test_code})`);
  addDetail(i18n.t('Collected'), ui.formatDateTime(item.collected_at));
  if (changeText(item)) addDetail(i18n.t('Change'), changeText(item));
  addDetail(i18n.t('Assigned to'), item.assigned_to_display_name || i18n.t('Unassigned'));
  if (item.follow_up_id) {
    const followUp = ui.el('a', {
      href: `patient.html?id=${encodeURIComponent(item.patient_id)}#tab-followups`,
      text: `${i18n.t(STATUS_LABELS[item.follow_up_status] || item.follow_up_status || 'Follow-up linked')}${item.follow_up_due_date ? ` · ${i18n.t('Due date')}: ${ui.formatDate(item.follow_up_due_date)}` : ''}`,
    });
    addDetail(i18n.t('Follow-up'), followUp);
  }
  if (item.reviewed_at) addDetail(i18n.t('Reviewed'), ui.formatDateTime(item.reviewed_at));

  const actions = ui.el('div', { class: 'lab-review-card__actions' });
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
        select.append(ui.el('option', { value: doctor.id, text: doctor.display_name }));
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
    const review = ui.el('button', {
      class: 'btn btn-primary btn-sm hit-slop lab-review-action',
      type: 'button',
      'data-action': 'review',
      disabled: !linkedActive,
      title: linkedActive
        ? i18n.t('Mark this lab result reviewed.')
        : (item.follow_up_id && item.follow_up_status === 'cancelled'
          ? i18n.t('The linked follow-up is cancelled; link a new follow-up first.')
          : i18n.t('Create a linked follow-up before marking reviewed.')),
      'aria-label': `${reviewLabel} ${item.test_name} ${i18n.t('result for')} ${item.patient_display_name}`,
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
    actions.append(review);
  }
  actions.append(ui.el('a', {
    class: 'btn btn-ghost btn-sm',
    href: patientLink(item),
  }, i18n.t('Open patient')));

  const warning = item.follow_up_id && item.follow_up_status === 'cancelled'
    ? ui.el('p', { class: 'lab-review-card__warning', role: 'status', text: i18n.t('Follow-up cancelled — action needed') })
    : null;
  return ui.el('li', { class: 'lab-review-item' },
    ui.el('article', {
      class: `card lab-review-card${item.review_status === 'reviewed' ? ' lab-review-card--reviewed' : ''}`,
      'aria-labelledby': titleId,
    },
      heading,
      ui.el('div', { class: 'lab-review-card__body' }, resultLine, details),
      warning,
      actions,
    ),
  );
}

function renderResults() {
  const region = document.getElementById('lab-reviews-region');
  if (!region) return;
  ui.clear(region);
  if (state.items.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No lab results to review',
      message: 'No abnormal lab results match these filters.',
      headingTag: 'h3',
    });
  } else {
    region.append(
      ui.el('ul', { class: 'lab-review-list', 'aria-label': i18n.t('Abnormal lab results') },
        state.items.map(renderCard),
      ),
    );
  }
  const paginationHost = document.getElementById('lab-reviews-pagination');
  if (paginationHost) {
    ui.clear(paginationHost);
    ui.renderPagination(paginationHost, {
      total: state.total,
      limit: PAGE_SIZE,
      offset: state.offset,
      count: state.items.length,
      itemLabel: 'lab results',
      onChange: (nextOffset) => {
        state.offset = nextOffset;
        void loadReviews();
      },
    });
  }
  renderCounts();
}

async function loadDoctors() {
  if (!auth.hasPermission(state.me, 'labreview:read')) return;
  try {
    const payload = await api.get('/lab-reviews/doctors');
    state.doctors = Array.isArray(payload && payload.items) ? payload.items : [];
  } catch {
    state.doctors = [];
  }
}

async function loadReviews() {
  const region = document.getElementById('lab-reviews-region');
  if (!region) return;
  if (!state.items.length) {
    ui.renderLoading(region, { label: 'Loading lab reviews', rows: 4 });
  }
  const query = currentQuery();
  try {
    const data = await api.get('/lab-reviews', query);
    state.items = Array.isArray(data && data.items) ? data.items : [];
    state.total = Number.isFinite(Number(data && data.total)) ? Number(data.total) : state.items.length;
    state.counts = data && data.counts ? data.counts : null;
    renderResults();
  } catch (error) {
    ui.renderErrorState(region, error, {
      describe: api.describeApiError,
      onRetry: () => loadReviews(),
      headingTag: 'h3',
    });
  }
}

function wireFilters() {
  const form = document.getElementById('lab-review-filter-form');
  const clear = document.getElementById('lab-review-clear');
  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      state.offset = 0;
      void loadReviews();
    });
  }
  if (clear) {
    clear.addEventListener('click', () => {
      for (const id of [
        'lab-review-status',
        'lab-review-assigned',
        'lab-review-flag',
        'lab-review-test',
        'lab-review-from',
        'lab-review-to',
        'lab-review-q',
      ]) {
        const node = document.getElementById(id);
        if (!node) continue;
        if (id === 'lab-review-status') node.value = 'active';
        else if (id === 'lab-review-assigned') node.value = '';
        else if (id === 'lab-review-flag') node.value = '';
        else node.value = '';
      }
      state.offset = 0;
      void loadReviews();
    });
  }
  document.getElementById('lab-reviews-refresh')?.addEventListener('click', () => {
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
    if (loading) loading.hidden = true;
    wireFilters();
    await loadDoctors();
    await loadReviews();
  } catch (error) {
    ui.renderErrorState(document.getElementById('page-body'), error, {
      describe: api.describeApiError,
      onRetry: () => window.location.reload(),
    });
  }
});
