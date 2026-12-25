// ---------------------------------------------------------------------------
// dashboard.js — "My Day" operational command center.
//
// One bounded aggregate request (GET /dashboard/my-day) supplies the
// permission-scoped data; the page never calls the Admin analytics endpoint,
// never stores clinical content in web storage, and never invents follow-ups.
// Doctors see their own day; Nurse/Admin keep the existing read-only clinic
// appointment scope. Data is refreshed explicitly, on visibility after 60 s,
// and after AI job events. Each section renders its own unavailable state.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import { appointmentTypeLabel } from './appointment-types.js';
import * as auth from './auth.js';
import * as commandMenu from './command-menu.js?v=20261109j';
import * as i18n from './i18n.js';
import * as prefetch from './prefetch.js';
import * as ui from './ui.js';

const CLINIC_TZ = 'Europe/Sofia';
const REFRESH_AFTER_MS = 60 * 1000;
const STATUS = {
  scheduled: { label: 'Scheduled', badge: 'badge--info' },
  confirmed: { label: 'Confirmed', badge: 'badge--ok' },
  arrived: { label: 'Arrived', badge: 'badge--warn' },
  in_room: { label: 'In room', badge: 'badge--info' },
  completed: { label: 'Completed', badge: 'badge--neutral' },
  cancelled: { label: 'Cancelled', badge: 'badge--alert' },
  no_show: { label: 'No show', badge: 'badge--warn' },
  past_unmarked: { label: 'Past — Status not updated', badge: 'badge--warn' },
};
const FOLLOW_UP_STATUS = {
  due: { label: 'Due', badge: 'badge--warn' },
  booked: { label: 'Booked', badge: 'badge--info' },
  completed: { label: 'Completed', badge: 'badge--ok' },
  cancelled: { label: 'Cancelled', badge: 'badge--alert' },
};
const AI_STATUS = {
  queued: { label: 'Queued', badge: 'badge--info' },
  running: { label: 'Processing', badge: 'badge--ai' },
  completed: { label: 'Completed', badge: 'badge--ok' },
  failed: { label: 'Failed', badge: 'badge--alert' },
};

const state = {
  user: null,
  data: null,
  loading: false,
  lastLoadedAt: 0,
  requestId: 0,
  refreshTimer: null,
};

function locale() {
  return i18n.getLanguage() === 'bg' ? 'bg-BG' : 'en-GB';
}

function clinicTimeZone() {
  return (state.data && state.data.timezone) || CLINIC_TZ;
}

function clinicFormatter(options) {
  try {
    return new Intl.DateTimeFormat(locale(), { timeZone: clinicTimeZone(), ...options });
  } catch {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
  }
}

function formatClinicTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return clinicFormatter({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

function formatClinicDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return clinicFormatter({
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function formatClinicDate(isoDate) {
  if (!isoDate) return '—';
  const date = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  return clinicFormatter({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
}

function greetingKey() {
  const hour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: clinicTimeZone(), hour: '2-digit', hourCycle: 'h23',
  }).format(new Date()));
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function statusBadge(status) {
  const entry = STATUS[status] || { label: status || 'Unknown', badge: 'badge--neutral' };
  return ui.el('span', { class: `badge ${entry.badge}`, text: i18n.t(entry.label) });
}

function aiStatusBadge(status) {
  const entry = AI_STATUS[status] || { label: status || 'Unknown', badge: 'badge--neutral' };
  return ui.el('span', { class: `badge ${entry.badge}`, text: i18n.t(entry.label) });
}

function kpiCard({ id, href, icon, label, value, note }) {
  const body = ui.el('div', { class: 'kpi-tile card my-day-kpi', id },
    ui.el('span', { class: 'my-day-kpi__icon', 'aria-hidden': 'true' }, ui.icon(icon)),
    ui.el('p', { class: 'kpi-tile__label', text: i18n.t(label) }),
    ui.el('p', { class: 'kpi-tile__value', text: String(value) }),
    note ? ui.el('p', { class: 'kpi-tile__note', text: note }) : null,
  );
  return href ? ui.el('a', { class: 'my-day-kpi-link', href }, body) : body;
}

function section({ id, title, linkHref = null, linkLabel = null }) {
  const head = ui.el('div', { class: 'toolbar my-day-section__head' },
    ui.el('h2', { class: 'card__title', id: `${id}-heading`, text: i18n.t(title) }),
    linkHref && linkLabel
      ? ui.el('a', { class: 'btn btn-secondary btn-sm', href: linkHref }, i18n.t(linkLabel))
      : null,
  );
  return { section: ui.el('section', { class: 'stack my-day-section', id, 'aria-labelledby': `${id}-heading` }, head), body: ui.el('div') };
}

function emptyPanel(title, message, href = null, linkLabel = null) {
  return ui.el('div', { class: 'state-panel state-panel--empty my-day-empty' },
    ui.el('h3', { class: 'state-panel__title', text: i18n.t(title) }),
    ui.el('p', { class: 'state-panel__text', text: i18n.t(message) }),
    href && linkLabel
      ? ui.el('div', { class: 'state-panel__actions' },
        ui.el('a', { class: 'btn btn-secondary', href }, i18n.t(linkLabel)))
      : null,
  );
}

function unavailablePanel(message) {
  return ui.el('p', { class: 'my-day-unavailable', role: 'status' }, i18n.t(message));
}

function appointmentMeta(appointment, data) {
  return [
    formatClinicTime(appointment.start_at) + '–' + formatClinicTime(appointment.end_at),
    appointmentTypeLabel(appointment.appointment_type, i18n.t('Visit')),
    data.scope === 'clinic' ? appointment.doctor_display_name : null,
  ].filter(Boolean).join(' · ');
}

function appointmentLink(appointment, label = 'Open appointment') {
  return ui.el('a', {
    class: 'my-day-appointment',
    href: `appointments.html?appointment=${encodeURIComponent(appointment.id)}`,
    'aria-label': `${i18n.t(label)} — ${appointment.patient_display_name}`,
  },
    ui.el('span', { class: 'my-day-appointment__time', text: formatClinicTime(appointment.start_at) }),
    ui.el('span', { class: 'my-day-appointment__body' },
      ui.el('span', { class: 'my-day-appointment__patient', text: appointment.patient_display_name, 'data-no-i18n': '' }),
      ui.el('span', { class: 'my-day-appointment__meta', text: appointmentMeta(appointment, state.data), 'data-no-i18n': '' }),
      ui.el('span', { class: 'my-day-appointment__mrn', text: appointment.patient_mrn, 'data-no-i18n': '' }),
    ),
    statusBadge(appointment.display_status),
    ui.el('span', { class: 'my-day-appointment__open', text: i18n.t('Open') }),
  );
}

function renderAppointments(data) {
  const result = section({
    id: 'my-day-schedule',
    title: "Today's Schedule",
    linkHref: `appointments.html?date=${encodeURIComponent(data.date)}`,
    linkLabel: 'Open calendar',
  });
  if (!data.appointments.available) {
    result.body.append(unavailablePanel(data.appointments.reason || 'Appointments are temporarily unavailable.'));
  } else if (data.appointments.items.length === 0) {
    result.body.append(emptyPanel(
      'Your schedule is clear for today.',
      'No appointments are scheduled for this clinic day.',
      `appointments.html?date=${encodeURIComponent(data.date)}`,
      'Open calendar',
    ));
  } else {
    const list = ui.el('ol', { class: 'timeline my-day-timeline' });
    for (const appointment of data.appointments.items) {
      list.append(ui.el('li', {
        class: `timeline__row my-day-timeline__row${appointment.status === 'cancelled' ? ' is-cancelled' : ''}`,
      }, appointmentLink(appointment)));
    }
    result.body.append(list);
  }
  result.section.append(result.body);
  return result.section;
}

function briefHref(appointment) {
  return `patient.html?id=${encodeURIComponent(appointment.patient_id)}&brief=1#tab-ai-patient`;
}

function renderUpcoming(data) {
  const result = section({
    id: 'my-day-upcoming',
    title: 'Upcoming Patient Visits',
    linkHref: `appointments.html?date=${encodeURIComponent(data.date)}`,
    linkLabel: 'Open calendar',
  });
  if (!data.appointments.available) {
    result.body.append(unavailablePanel(
      data.appointments.reason || 'Appointments are temporarily unavailable.',
    ));
  } else if (!data.upcoming_visits.length) {
    result.body.append(emptyPanel(
      'No upcoming visits',
      'There are no scheduled or confirmed visits in the next seven days.',
    ));
  } else {
    const grid = ui.el('div', { class: 'my-day-visits' });
    for (const visit of data.upcoming_visits) {
      const actions = ui.el('div', { class: 'my-day-visit__actions' },
        ui.el('a', { class: 'btn btn-secondary btn-sm', href: `patient.html?id=${encodeURIComponent(visit.patient_id)}` }, i18n.t('Open patient record')),
        ui.el('a', { class: 'btn btn-primary btn-sm', href: briefHref(visit) }, i18n.t('Prepare Patient Brief')),
      );
      grid.append(ui.el('article', { class: 'card my-day-visit' },
        ui.el('div', { class: 'my-day-visit__head' },
          ui.el('strong', { text: visit.patient_display_name, 'data-no-i18n': '' }),
          statusBadge(visit.display_status),
        ),
        ui.el('p', { class: 'my-day-visit__when', text: `${formatClinicDateTime(visit.start_at)} · ${appointmentTypeLabel(visit.appointment_type, i18n.t('Visit'))}` }),
        ui.el('p', { class: 'my-day-visit__mrn', text: visit.patient_mrn, 'data-no-i18n': '' }),
        data.scope === 'clinic' ? ui.el('p', { class: 'my-day-visit__doctor', text: visit.doctor_display_name }) : null,
        actions,
      ));
    }
    result.body.append(grid);
  }
  result.section.append(result.body);
  return result.section;
}

function followUpStatusBadge(item) {
  if (item && item.overdue) {
    return ui.el('span', { class: 'badge badge--alert', text: i18n.t('Overdue') });
  }
  const entry = FOLLOW_UP_STATUS[item && item.status] || {
    label: item && item.status ? item.status : 'Unknown',
    badge: 'badge--neutral',
  };
  return ui.el('span', { class: `badge ${entry.badge}`, text: i18n.t(entry.label) });
}

function renderFollowUps(data) {
  const result = section({ id: 'my-day-followups', title: 'Patients Requiring Follow-up' });
  if (!data.follow_ups.available) {
    result.body.append(emptyPanel(
      'Structured follow-ups are not available yet',
      data.follow_ups.reason || 'Follow-up requirements are temporarily unavailable.',
    ));
  } else if (!data.follow_ups.items.length) {
    result.body.append(emptyPanel(
      'No follow-ups due',
      'There are no active recorded follow-up requirements.',
    ));
  } else {
    const list = ui.el('div', { class: 'my-day-followups' });
    for (const item of data.follow_ups.items) {
      list.append(ui.el('a', {
        class: 'card my-day-followup',
        href: `patient.html?id=${encodeURIComponent(item.patient_id)}#tab-followups`,
      },
        ui.el('strong', { text: item.patient_display_name, 'data-no-i18n': '' }),
        item.reason ? ui.el('span', { class: 'my-day-followup__reason', text: item.reason, 'data-no-i18n': '' }) : null,
        ui.el('span', { text: item.due_date ? formatClinicDate(item.due_date) : i18n.t('No due date') }),
        followUpStatusBadge(item),
      ));
    }
    result.body.append(list);
  }
  result.section.append(result.body);
  return result.section;
}

function aiJobHref(job) {
  if (job.patient_id) {
    return `patient.html?id=${encodeURIComponent(job.patient_id)}&job=${encodeURIComponent(job.id)}#tab-ai-patient`;
  }
  if (job.thread_id) {
    return `ai.html?thread=${encodeURIComponent(job.thread_id)}&job=${encodeURIComponent(job.id)}`;
  }
  return 'ai.html';
}

function renderAiActivity(data) {
  const result = section({ id: 'my-day-ai', title: 'AI Assistant Activity', linkHref: 'ai.html', linkLabel: 'Open AI Assistant' });
  const activity = data.ai_activity;
  if (!activity.available) {
    result.body.append(unavailablePanel(activity.reason || 'AI activity is temporarily unavailable.'));
  } else if (!activity.items.length) {
    result.body.append(emptyPanel(
      'No AI tasks yet',
      'Background AI requests and their completion status will appear here.',
    ));
  } else {
    const list = ui.el('div', { class: 'my-day-ai-list' });
    for (const job of activity.items) {
      const kind = job.kind === 'patient' ? i18n.t('AI Patient') : i18n.t('AI Assistant');
      const timing = job.completed_at
        ? `${i18n.t('Submitted')} ${formatClinicDateTime(job.created_at)} · ${i18n.t('Completed')} ${formatClinicDateTime(job.completed_at)}`
        : `${i18n.t('Submitted')} ${formatClinicDateTime(job.created_at)}`;
      list.append(ui.el('a', { class: 'my-day-ai-row card', href: aiJobHref(job) },
        ui.el('span', { class: 'my-day-ai-row__main' },
          ui.el('strong', { text: kind }),
          ui.el('span', { class: 'my-day-ai-row__time', text: timing }),
        ),
        aiStatusBadge(job.status),
      ));
    }
    result.body.append(list);
    if (activity.completed_unacknowledged || activity.failed_unacknowledged) {
      result.body.append(ui.el('p', { class: 'my-day-note', text: i18n.t('{completed} completed and {failed} failed task(s) are waiting for your attention.', {
        completed: activity.completed_unacknowledged,
        failed: activity.failed_unacknowledged,
      }) }));
    }
  }
  result.section.append(result.body);
  return result.section;
}

function renderCompleted(data) {
  const result = section({
    id: 'my-day-completed',
    title: 'Recently Completed',
    linkHref: 'appointments.html?view=history',
    linkLabel: 'View Appointment History',
  });
  if (!data.appointments.available) {
    result.body.append(unavailablePanel(
      data.appointments.reason || 'Appointments are temporarily unavailable.',
    ));
  } else if (!data.recent_completed.length) {
    result.body.append(emptyPanel('No completed visits yet', 'Completed appointments will appear here.'));
  } else {
    const list = ui.el('div', { class: 'my-day-completed-list' });
    for (const appointment of data.recent_completed) {
      list.append(ui.el('a', {
        class: 'card my-day-completed',
        href: `appointments.html?appointment=${encodeURIComponent(appointment.id)}`,
      },
        ui.el('strong', { text: appointment.patient_display_name, 'data-no-i18n': '' }),
        ui.el('span', { class: 'my-day-completed__meta', text: `${formatClinicDateTime(appointment.start_at)} · ${appointmentTypeLabel(appointment.appointment_type, i18n.t('Visit'))}` }),
        statusBadge(appointment.display_status),
      ));
    }
    result.body.append(list);
  }
  result.section.append(result.body);
  return result.section;
}

function renderQuickActions(user) {
  const links = [];
  if (auth.hasPermission(user, 'patient:read')) {
    links.push({ href: 'patients.html', icon: 'users', title: 'Find a patient', text: 'Search demographics, labs, prescriptions and encounters.' });
  }
  if (auth.hasPermission(user, 'appointment:read')) {
    links.push({ href: 'appointments.html', icon: 'calendar', title: 'Appointment calendar', text: 'Plan, reschedule and review the full clinic calendar.' });
  }
  if (auth.hasPermission(user, 'message:read')) {
    links.push({ href: 'messages.html', icon: 'mail', title: 'Messages', text: 'Open your private inbox and sent messages.' });
  }
  if (auth.hasAnyPermission(user, ['staff:read', 'staff:manage', 'role:assign'])) {
    links.push({ href: 'admin.html', icon: 'shield', title: 'Staff management', text: 'Staff accounts, roles and the audit log where permitted.' });
  }
  if (!links.length) return null;
  const list = ui.el('div', { class: 'quick-links' });
  for (const link of links) {
    list.append(ui.el('a', { class: 'quick-link card', href: link.href },
      ui.el('span', { class: 'quick-link__icon', 'aria-hidden': 'true', html: ui.ICONS[link.icon] }),
      ui.el('div', { class: 'quick-link__body' },
        ui.el('h3', { class: 'quick-link__title', text: i18n.t(link.title) }),
        ui.el('p', { class: 'quick-link__text', text: i18n.t(link.text) }),
      ),
      ui.el('span', { class: 'quick-link__cta', 'aria-hidden': 'true', html: ui.ICONS.chevronRight }),
    ));
  }
  return ui.el('section', { class: 'stack my-day-section', 'aria-labelledby': 'my-day-quick-heading' },
    ui.el('h2', { class: 'card__title', id: 'my-day-quick-heading', text: i18n.t('Quick actions') }),
    list,
  );
}

function renderHeader(data) {
  const greeting = document.getElementById('welcome-heading');
  if (greeting) greeting.textContent = `${i18n.t(greetingKey())}, ${data.current_user.display_name}`;
  const title = document.getElementById('my-day-title');
  if (title) title.textContent = i18n.t('My Day');
  const subtitle = document.getElementById('my-day-subtitle');
  if (subtitle) subtitle.textContent = i18n.t('Your daily overview. Everything you need to stay on top of your work.');
  const date = document.getElementById('my-day-date');
  if (date) date.textContent = formatClinicDate(data.date);
  const clock = document.getElementById('my-day-clock');
  if (clock) clock.textContent = `${formatClinicTime(data.generated_at)} · ${data.timezone}`;
  const refreshed = document.getElementById('my-day-refreshed');
  if (refreshed) refreshed.textContent = `${i18n.t('Last refreshed')} ${formatClinicTime(data.generated_at)}`;
}

function render(data) {
  state.data = data;
  renderHeader(data);
  const body = ui.clear(document.getElementById('page-body'));
  const appointments = data.appointments;
  const kpis = ui.el('div', { class: 'kpi-grid my-day-kpis' },
    kpiCard({
      id: 'my-day-kpi-appointments',
      href: `appointments.html?date=${encodeURIComponent(data.date)}`,
      icon: 'calendar',
      label: "Today's Appointments",
      value: appointments.available ? appointments.counts.total : '—',
      note: appointments.available
        ? [
          `${appointments.counts.upcoming} ${i18n.t('upcoming')}`,
          `${appointments.counts.completed} ${i18n.t('completed')}`,
          appointments.counts.cancelled + appointments.counts.no_show
            ? `${appointments.counts.cancelled + appointments.counts.no_show} ${i18n.t('cancelled/no-show')}`
            : null,
        ].filter(Boolean).join(' · ')
        : i18n.t('Unavailable'),
    }),
    kpiCard({
      id: 'my-day-kpi-followups',
      href: data.follow_ups.available ? '#my-day-followups' : null,
      icon: 'clipboard',
      label: 'Follow-ups',
      value: data.follow_ups.available
        ? String(data.follow_ups.active_count != null ? data.follow_ups.active_count : data.follow_ups.items.length)
        : i18n.t('Not available'),
      note: data.follow_ups.available
        ? (data.follow_ups.overdue_count > 0
          ? `${data.follow_ups.overdue_count} ${i18n.t('overdue')}`
          : i18n.t('Recorded follow-up requirements'))
        : i18n.t('No structured follow-up source yet'),
    }),
    kpiCard({
      id: 'my-day-kpi-messages',
      href: 'messages.html',
      icon: 'mail',
      label: 'Unread Messages',
      value: data.messages.available ? String(data.messages.unread_total || 0) : '—',
      note: data.messages.available
        ? i18n.t('In your private inbox')
        : (data.messages.reason || i18n.t('Unavailable')),
    }),
    kpiCard({
      id: 'my-day-kpi-ai',
      href: '#my-day-ai',
      icon: 'sparkles',
      label: 'AI Tasks Processing',
      value: data.ai_activity.available ? String(data.ai_activity.active_count) : '—',
      note: data.ai_activity.available
        ? `${data.ai_activity.completed_unacknowledged} ${i18n.t('completed')} · ${data.ai_activity.failed_unacknowledged} ${i18n.t('failed')}`
        : (data.ai_activity.reason || i18n.t('Unavailable')),
    }),
  );
  body.append(ui.el('div', { class: 'stack-lg' },
    kpis,
    renderAppointments(data),
    renderUpcoming(data),
    renderFollowUps(data),
    renderAiActivity(data),
    renderCompleted(data),
    renderQuickActions(state.user),
  ));
  ui.markBlurReady(body);
}

function setStatus(message) {
  const node = document.getElementById('my-day-status');
  if (node) node.textContent = message || '';
}

async function load({ background = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  const request = ++state.requestId;
  if (!background && !state.data) {
    ui.renderBlurPlaceholder(document.getElementById('page-body'), {
      label: 'Loading your day',
      variant: 'welcome',
    });
  }
  try {
    const data = await api.get('/dashboard/my-day');
    if (request !== state.requestId) return;
    state.lastLoadedAt = Date.now();
    render(data);
    setStatus(i18n.t('My Day refreshed.'));
  } catch (error) {
    if (request !== state.requestId) return;
    if (state.data) {
      setStatus(`${i18n.t('Refresh failed')}: ${api.describeApiError(error).message}`);
    } else {
      ui.renderErrorState(document.getElementById('page-body'), error, {
        describe: api.describeApiError,
        onRetry: () => load(),
      });
    }
  } finally {
    if (request === state.requestId) state.loading = false;
  }
}

function scheduleRefresh() {
  if (state.refreshTimer) clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(() => {
    state.refreshTimer = null;
    if (!document.hidden) void load({ background: true });
  }, 800);
  if (state.refreshTimer && typeof state.refreshTimer.unref === 'function') {
    state.refreshTimer.unref();
  }
}

function wireRefresh() {
  document.getElementById('my-day-refresh')?.addEventListener('click', () => {
    void load({ background: Boolean(state.data) });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (Date.now() - state.lastLoadedAt >= REFRESH_AFTER_MS) {
      void load({ background: true });
    }
  });
  for (const eventName of ['medicore:ai-job-created', 'medicore:ai-job-finished']) {
    window.addEventListener(eventName, scheduleRefresh);
  }
}

ui.onReady(async () => {
  ui.setRetryHandler(() => window.location.reload());
  ui.renderBlurPlaceholder(document.getElementById('page-body'), {
    label: 'Loading your day',
    variant: 'welcome',
  });
  prefetch.warmModules(['assets/js/patients.js', 'assets/js/patient.js']);
  try {
    const user = await auth.initAuthChrome({ active: 'dashboard' });
    if (!user) return;
    state.user = user;
    commandMenu.initCommandMenu({ user });
    wireRefresh();
    document.addEventListener('medicore:languagechange', () => {
      if (state.data) render(state.data);
    });
    await load();
  } catch (error) {
    ui.renderErrorState(document.getElementById('page-body'), error, {
      describe: api.describeApiError,
      onRetry: () => window.location.reload(),
    });
  }
});
