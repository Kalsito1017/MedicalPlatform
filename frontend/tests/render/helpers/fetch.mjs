import { DOCTOR } from './fixtures/staff.mjs';
import { ENCOUNTERS, LAB_TRENDS, PATIENT_DIAGNOSES } from './fixtures/clinical.mjs';
import { EMPTY_CONVERSATIONS, EMPTY_THREADS, THREAD_MESSAGES } from './fixtures/ai.mjs';
import { EMPTY_MY_DAY } from './fixtures/dashboard.mjs';

export const json = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: {
    get: (name) => {
      const key = Object.keys(headers).find((h) => h.toLowerCase() === name.toLowerCase());
      return key ? headers[key] : null;
    },
  },
  json: async () => body,
});

export function makeFetch({ me = DOCTOR, patients, patient, summary, diagnoses = PATIENT_DIAGNOSES, labs, trend = LAB_TRENDS, prescriptions, encounters = ENCOUNTERS, staff, audit, sessions = { items: [], total: 0, limit: 20, offset: 0 }, permissionPolicy = null, ai, conversations, threads, threadMessages = THREAD_MESSAGES, analytics, messages, messageRecipients, messageCounts, conversationMessages, conversationRead, dashboard = EMPTY_MY_DAY, routes = [], calls = [] }) {
  // A payload carrying a numeric `status` (and no `ok` flag) is an error
  // response: { status, code?, message?, retryAfter? }. A non-200 success
  // carries `ok: true` (e.g. { status: 204, ok: true }).
  const respond = (payload) => {
    if (payload instanceof Error) throw payload;
    if (payload && typeof payload === 'object' && typeof payload.status === 'number' && payload.ok !== true) {
      const code = payload.code || ({
        400: 'validation_error',
        401: 'unauthenticated',
        403: 'forbidden',
        404: 'not_found',
        409: 'conflict',
        429: 'rate_limited',
        500: 'internal_error',
        503: 'dependency_unavailable',
      }[payload.status] || 'forbidden');
      const headers = payload.retryAfter != null ? { 'Retry-After': String(payload.retryAfter) } : {};
      return json(
        payload.status,
        { error: { code, message: payload.message || '', request_id: payload.requestId || 'req-test' } },
        headers,
      );
    }
    if (payload && typeof payload === 'object' && payload.ok === true) {
      return json(payload.status, payload.body !== undefined ? payload.body : null);
    }
    return json(200, payload);
  };
  return async (url, init = {}) => {
    calls.push({ url, init });
    const [path] = url.split('?');
    const method = (init.method || 'GET').toUpperCase();

    for (const route of routes) {
      const routeMethod = (route.method || 'GET').toUpperCase();
      const matches = typeof route.match === 'string' ? path === route.match : route.match.test(path);
      if (routeMethod !== method || !matches) continue;
      const isJsonBody = typeof init.body === 'string';
      const payload = typeof route.response === 'function'
        ? route.response({
            path,
            method,
            init,
            body: isJsonBody && init.body ? JSON.parse(init.body) : null,
            formData: !isJsonBody && init.body ? init.body : null,
          })
        : route.response;
      return respond(payload);
    }

    if (path.endsWith('/auth/me')) {
      return respond(me);
    }
    if (path.endsWith('/dashboard/my-day') && method === 'GET') {
      return respond(dashboard);
    }
    if (path.endsWith('/auth/login')) return json(200, me);
    if (path.endsWith('/auth/logout')) return json(204, null);
    if (/\/patients\/[^/]+\/timeline$/.test(path)) {
      if (routes && routes.some((route) => String(route.match).includes('timeline'))) {
        // handled by route list above; this guard is only for clarity
      }
      throw new Error(`unstubbed timeline request: ${method} ${url}`);
    }
    if (/\/patients\/[^/]+\/notes\/[^/]+$/.test(path)) {
      throw new Error(`unstubbed note request: ${method} ${url}`);
    }
    if (/\/patients\/[^/]+\/labs\/trends$/.test(path)) return respond(trend);
    if (/\/patients\/[^/]+\/diagnoses$/.test(path)) return respond(diagnoses);
    if (/\/patients\/[^/]+\/labs$/.test(path)) return respond(labs);
    if (/\/patients\/[^/]+\/prescriptions$/.test(path)) return respond(prescriptions);
    if (/\/patients\/[^/]+\/encounters$/.test(path)) return respond(encounters);
    if (/\/patients\/[^/]+\/summary$/.test(path)) return respond(summary);
    if (/\/patients\/[^/]+$/.test(path)) return respond(patient);
    if (path.endsWith('/patients')) return respond(patients);
    if (path.endsWith('/staff/sessions') && method === 'GET') {
      return respond(sessions);
    }
    if (path.endsWith('/staff/permission-policy') && method === 'GET') {
      return respond(permissionPolicy || {
        items: [
          {
            role: 'nurse',
            permission: 'patient:create',
            description: 'Register new patient records when a patient arrives for the first time.',
            default_enabled: true,
            enabled: true,
            overridden: false,
          },
          {
            role: 'nurse',
            permission: 'appointment:write',
            description: 'Create, reschedule and cancel appointments for any doctor, including voice scheduling.',
            default_enabled: true,
            enabled: true,
            overridden: false,
          },
          {
            role: 'nurse',
            permission: 'followup:write',
            description: 'Create follow-up requirements for patients and update their status.',
            default_enabled: true,
            enabled: true,
            overridden: false,
          },
          {
            role: 'nurse',
            permission: 'labreview:triage',
            description: 'Acknowledge abnormal lab results and create linked follow-ups.',
            default_enabled: true,
            enabled: true,
            overridden: false,
          },
        ],
      });
    }
    if (path.endsWith('/staff') && method === 'GET') {
      if (staff === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(staff);
    }
    if (path.endsWith('/audit') && method === 'GET') {
      if (audit === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(audit);
    }
    if (path.endsWith('/ai/ask') && method === 'POST') {
      if (ai === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(ai);
    }
    if (path.endsWith('/ai/threads') && method === 'GET') {
      const page = threads || EMPTY_THREADS;
      const params = new URLSearchParams(url.split('?')[1] || '');
      let items = Array.isArray(page.items) ? page.items.slice() : [];
      if (params.get('pinned') === 'true') items = items.filter((item) => item.pinned);
      if (params.get('pinned') === 'false') items = items.filter((item) => !item.pinned);
      const query = (params.get('q') || '').toLowerCase();
      if (query) items = items.filter((item) => String(item.title || '').toLowerCase().includes(query));
      return respond({ ...page, items, total: items.length });
    }
    if (path.endsWith('/ai/threads') && method === 'POST') {
      const created = {
        id: 'thread-new',
        patient_id: null,
        title: 'New thread',
        pinned: false,
        message_count: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (threads) {
        threads.items = [created, ...(threads.items || [])];
        threads.total = (threads.total || 0) + 1;
      }
      return json(201, created);
    }
    if (/\/ai\/threads\/[^/]+\/messages$/.test(path) && method === 'GET') {
      const id = path.match(/\/ai\/threads\/([^/]+)\/messages$/)[1];
      return respond(threadMessages[id] || { items: [], total: 0, limit: 100, offset: 0 });
    }
    if (/\/ai\/threads\/[^/]+$/.test(path) && method === 'GET') {
      const id = path.match(/\/ai\/threads\/([^/]+)$/)[1];
      const found = threads && threads.items.find((item) => item.id === id);
      return respond(found || { status: 404, message: 'Thread not found.' });
    }
    if (/\/ai\/threads\/[^/]+$/.test(path) && method === 'PATCH') {
      const id = path.match(/\/ai\/threads\/([^/]+)$/)[1];
      const found = threads && threads.items.find((item) => item.id === id);
      const patch = typeof init.body === 'string' ? JSON.parse(init.body) : {};
      if (found && typeof patch.pinned === 'boolean') found.pinned = patch.pinned;
      if (found && typeof patch.title === 'string' && patch.title.trim()) found.title = patch.title.trim();
      return respond(found ? { ...found } : { status: 404, message: 'Thread not found.' });
    }
    if (/\/ai\/threads\/[^/]+$/.test(path) && method === 'DELETE') {
      const id = path.match(/\/ai\/threads\/([^/]+)$/)[1];
      if (threads) {
        threads.items = (threads.items || []).filter((item) => item.id !== id);
        threads.total = Math.max(0, (threads.total || 0) - 1);
      }
      return json(204, null);
    }
    if (path.endsWith('/ai/threads') && method === 'DELETE') {
      if (threads) {
        threads.items = [];
        threads.total = 0;
      }
      return json(204, null);
    }
    if (path.endsWith('/ai/conversations') && method === 'GET') {
      return respond(conversations === undefined ? EMPTY_CONVERSATIONS : conversations);
    }
    if (path.endsWith('/ai/conversations') && method === 'DELETE') {
      return json(204, null);
    }
    if (/\/ai\/conversations\/[^/]+$/.test(path) && method === 'DELETE') {
      return json(204, null);
    }
    if (path.endsWith('/messages/counts') && method === 'GET') {
      const counts = messageCounts || {
        inbox_total: 0,
        unread_total: 0,
        sent_total: 0,
      };
      return respond(counts);
    }
    if (/\/messages\/conversations\/[^/]+\/read$/.test(path) && method === 'POST') {
      const staffId = decodeURIComponent(path.match(/\/messages\/conversations\/([^/]+)\/read$/)[1]);
      if (typeof conversationRead === 'function') return respond(conversationRead(staffId));
      if (conversationRead !== undefined) return respond(conversationRead);
      return json(200, { updated: 0 });
    }
    if (/\/messages\/conversations\/[^/]+$/.test(path) && method === 'GET') {
      const staffId = decodeURIComponent(path.match(/\/messages\/conversations\/([^/]+)$/)[1]);
      const page = conversationMessages && conversationMessages[staffId];
      if (page === undefined) {
        throw new Error(`unstubbed conversation messages request: ${method} ${url}`);
      }
      const params = new URLSearchParams(url.split('?')[1] || '');
      const limit = Number(params.get('limit')) || 50;
      const offset = Number(params.get('offset')) || 0;
      const items = Array.isArray(page.items) ? page.items.slice() : [];
      return respond({
        ...page,
        items: items.slice(offset, offset + limit),
        total: Number.isFinite(Number(page.total)) ? Number(page.total) : items.length,
        limit,
        offset,
      });
    }
    if (path.endsWith('/messages/conversations') && method === 'GET') {
      if (messages === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      const params = new URLSearchParams(url.split('?')[1] || '');
      let items = Array.isArray(messages.items) ? messages.items.slice() : [];
      const query = (params.get('q') || '').toLowerCase();
      if (query) {
        items = items.filter((item) => {
          const name = String(item.display_name || '').toLowerCase();
          const last = item.last_message || {};
          const subject = String(last.subject || '').toLowerCase();
          const body = String(last.body || '').toLowerCase();
          return name.includes(query) || subject.includes(query) || body.includes(query);
        });
      }
      const limit = Number(params.get('limit')) || 50;
      const offset = Number(params.get('offset')) || 0;
      const total = query
        ? items.length
        : (Number.isFinite(Number(messages.total)) ? Number(messages.total) : items.length);
      return respond({
        ...messages,
        items: items.slice(offset, offset + limit),
        total,
        limit,
        offset,
      });
    }
    if (path.endsWith('/messages/recipients') && method === 'GET') {
      if (messageRecipients === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(messageRecipients);
    }
    if (path.endsWith('/messages') && method === 'GET') {
      if (messages === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(messages);
    }
    if (path.endsWith('/analytics/summary') && method === 'GET') {
      if (analytics === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(analytics);
    }
    throw new Error(`unstubbed request: ${method} ${url}`);
  };
}
