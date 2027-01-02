// ui patterns render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { JS, bootDom, dispatchWindowEvent, freshPage, settle, textOf } from './helpers/dom.mjs';
import { json, makeFetch } from './helpers/fetch.mjs';
import { CONVERSATIONS } from './helpers/fixtures/ai.mjs';
import { LABS, PATIENT, PRESCRIPTIONS, SUMMARY } from './helpers/fixtures/clinical.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { PATIENT_IDS, PATIENT_TAB_FIXTURE, PRINT_BUTTON_FIXTURE } from './helpers/fixtures/patient.mjs';
import { DOCTOR, NO_PATIENT_READ } from './helpers/fixtures/staff.mjs';

const cache = await import(JS + 'cache.js');
const prefetch = await import(JS + 'prefetch.js');
const toast = await import(JS + 'toast.js');
const ui = await import(JS + 'ui.js');

await check('heart loaders show on first load and are replaced by real content', async () => {
  let releasePatients = null;
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/auth/me')) return json(200, DOCTOR);
    if (url.includes('/patients')) {
      return new Promise((resolve) => {
        releasePatients = () => resolve(json(200, { items: [PATIENT], total: 1, limit: 20, offset: 0 }));
      });
    }
    throw new Error(`unstubbed request: ${url}`);
  };
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const region = document.getElementById('patients-region');
  assert(region.querySelector('.loading-block'), 'first load must show the loading placeholder');
  assert(region.querySelector('.heart-loader__img'), 'the placeholder must show the heart loader');
  assertContains(textOf(region), 'Loading patients', 'the placeholder must announce its label');

  releasePatients();
  await settle();
  assertContains(textOf(region), 'Ann Test', 'content must replace the placeholder');
  assertEqualLocal(region.querySelector('.loading-block'), null, 'the placeholder must be gone once data arrives');
  assertEqualLocal(region.querySelector('.heart-loader__img'), null, 'the heart must be gone once data arrives');
});

await check('stale-while-revalidate renders cached data instantly then refreshes in the background', async () => {
  let patientCallCount = 0;
  let releaseSecond = null;
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/auth/me')) return json(200, DOCTOR);
    if (url.includes('/patients')) {
      patientCallCount += 1;
      if (patientCallCount === 1) {
        return json(200, { items: [PATIENT], total: 1, limit: 20, offset: 0 });
      }
      return new Promise((resolve) => {
        releaseSecond = () => resolve(json(200, {
          items: [
            PATIENT,
            { id: 'p2', display_name: 'Bob Test', mrn: 'MRN-0002' },
          ],
          total: 2,
          limit: 20,
          offset: 0,
        }));
      });
    }
    throw new Error(`unstubbed request: ${url}`);
  };
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const region = document.getElementById('patients-region');
  assertContains(textOf(region), 'Ann Test', 'first load must render the data');

  // A second load of the same URL must serve the cache immediately and
  // revalidate in the background (no loader, no flicker).
  const input = document.getElementById('patient-search');
  input.value = '';
  await input.dispatch('input');
  await settle(400); // search debounce

  assertEqualLocal(patientCallCount, 2, 'the second load must still revalidate against the API');
  assertContains(textOf(region), 'Ann Test', 'cached data must render instantly on the second load');
  assert(!textOf(region).includes('Bob Test'), 'nothing may change until the revalidation lands');
  assertEqualLocal(region.querySelector('.loading-block'), null, 'a cache hit must not show the heart loader');
  assertContains(textOf(document.getElementById('patients-status')), '1 patient found', 'cached status must render instantly');
  assert(region.querySelector('.sync-chip'), 'a tiny updating indicator must mark the background refresh');

  releaseSecond();
  await settle();
  assertContains(textOf(region), 'Bob Test', 'the revalidated payload must update the DOM');
  assertEqualLocal(region.querySelector('.sync-chip'), null, 'the updating indicator must clear');
  assertContains(textOf(document.getElementById('patients-status')), '2 patients found', 'status must follow the refresh');
});

await check('hero placeholders (heart loader) swap to content via the ready class', async () => {
  const document = bootDom([]);
  const region = document.createElement('div');
  document.body.append(region);

  ui.renderBlurPlaceholder(region, { label: 'Loading patient demographics', variant: 'hero' });
  assert(region.classList.contains('blur-region'), 'the region must carry the blur-region class');
  assert(region.classList.contains('is-loading'), 'the region must be marked loading');
  assert(region.querySelector('.blur-placeholder'), 'the hero placeholder must render');
  assertContains(textOf(region), 'Loading patient demographics', 'the placeholder must announce its label');
  assert(region.querySelector('.heart-loader__img'), 'the placeholder must show the heart loader');
  assert(region.querySelector('.heart-loader--md'), 'the hero placeholder takes the md heart');

  ui.clear(region);
  region.append(ui.el('p', { text: 'Real demographics' }));
  ui.markBlurReady(region);
  assertEqualLocal(region.querySelector('.blur-placeholder'), null, 'the placeholder must be gone');
  assertEqualLocal(region.querySelector('.heart-loader__img'), null, 'the heart must be gone');
  assert(region.classList.contains('is-ready'), 'the ready class must be toggled on');
  assert(!region.classList.contains('is-loading'), 'the loading class must clear');

  // Re-targeting: further swaps stay consistent (class toggling is idempotent),
  // and the answer variant takes the lg heart of the AI answer region.
  ui.renderBlurPlaceholder(region, { variant: 'answer' });
  assert(region.querySelector('.heart-loader--lg'), 'the answer placeholder takes the lg heart');
  ui.markBlurReady(region);
  assert(region.classList.contains('is-ready'), 'repeated swaps settle on the ready state');
});

await check('patient header card shows a blur placeholder that sharpens in on arrival', async () => {
  let releaseDemographics = null;
  const baseFetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  globalThis.fetch = async (url, init = {}) => {
    const path = url.split('?')[0];
    if (path.endsWith('/patients/p1')) {
      // Pending demographics request (exactly like a real slow fetch).
      return new Promise((resolve) => {
        releaseDemographics = () => resolve(json(200, PATIENT));
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const region = document.getElementById('demographics-region');
  assert(region.querySelector('.blur-placeholder'), 'the hero header must show the placeholder');
  assert(region.querySelector('.heart-loader__img'), 'the hero placeholder must show the heart loader');
  assertEqualLocal(region.querySelector('.loading-block'), null, 'hero regions use the hero placeholder, not the list loader');

  releaseDemographics();
  await settle();
  assertContains(textOf(region), 'MRN-0001', 'the real demographics must replace the placeholder');
  assertEqualLocal(region.querySelector('.blur-placeholder'), null, 'the placeholder must be gone on arrival');
  assert(region.classList.contains('is-ready'), 'the ready class must trigger the blur-in');
});

await check('panel swaps run through the view-transition helper with an instant fallback', async () => {
  globalThis.fetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  const document = bootDom([
    ...CHROME_IDS,
    ...PATIENT_IDS,
    {
      id: 'patient-tabs',
      class: 'tabs',
      attrs: { role: 'tablist' },
      children: [
        {
          id: 'tab-summary',
          tag: 'button',
          class: 'tab is-active',
          attrs: { role: 'tab', 'aria-controls': 'panel-summary', 'aria-selected': 'true' },
          text: 'Summary',
        },
        {
          id: 'tab-labs',
          tag: 'button',
          class: 'tab',
          attrs: { role: 'tab', 'aria-controls': 'panel-labs', 'aria-selected': 'false', tabindex: '-1' },
          text: 'Labs',
        },
      ],
    },
    { id: 'panel-summary', class: 'tab-panel', attrs: { role: 'tabpanel' } },
    { id: 'panel-labs', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  ]);
  globalThis.location.search = '?id=p1';

  let transitions = 0;
  const original = document.startViewTransition;
  document.startViewTransition = (update) => {
    transitions += 1;
    return original.call(document, update);
  };

  await freshPage('patient.js');
  await settle();

  await document.getElementById('tab-labs').dispatch('click');
  assertEqualLocal(document.getElementById('panel-labs').hidden, false, 'the labs panel must show');
  assertEqualLocal(document.getElementById('panel-summary').hidden, true, 'the summary panel must hide');
  assert(transitions >= 1, 'tab swaps must run through the view-transition helper');

  // Feature-detected fallback: without startViewTransition the swap is instant.
  document.startViewTransition = undefined;
  transitions = 0;
  await document.getElementById('tab-summary').dispatch('click');
  assertEqualLocal(document.getElementById('panel-summary').hidden, false, 'the fallback must still switch panels');
  assertEqualLocal(document.getElementById('panel-labs').hidden, true, 'the fallback must hide the other panel');
  assertEqualLocal(transitions, 0, 'no transition may run without the API');
});

await check('swipe-to-dismiss keeps the sheet below the threshold and dismisses above it without confirming', async () => {
  bootDom([]);

  // First gesture: below the threshold — the sheet stays open and springs back.
  let resolved;
  const promise = ui.confirmDialog({
    title: 'Sign out',
    message: 'Sign out?',
    confirmLabel: 'Sign out',
  });
  promise.then((value) => {
    resolved = value;
  });
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'the confirm dialog must open as a sheet');
  const grabber = dialog.querySelector('.sheet-grabber');
  assert(grabber, 'the sheet must expose a grab handle');

  await grabber.dispatch('pointerdown', { clientX: 100, clientY: 100, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 100, clientY: 140, pointerType: 'touch' });
  assertEqualLocal(dialog.style.getPropertyValue('--sheet-dy'), '40px', 'the sheet must follow the finger');
  await grabber.dispatch('pointerup', {});
  await settle();
  assertEqualLocal(resolved, undefined, 'a small drag must not resolve the dialog');
  assertEqualLocal(dialog.open, true, 'a small drag must keep the sheet open');
  assertEqualLocal(dialog.style.getPropertyValue('--sheet-dy'), '0px', 'the sheet must spring back');

  // Upward drag past the resting position: rubber-band resistance, then snap back.
  await grabber.dispatch('pointerdown', { clientX: 100, clientY: 220, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 100, clientY: 160, pointerType: 'touch' });
  const upwardOffset = Number.parseFloat(dialog.style.getPropertyValue('--sheet-dy'));
  assert(upwardOffset < 0 && upwardOffset > -60, `upward drag must rubber-band, got ${upwardOffset}`);
  await grabber.dispatch('pointerup', {});
  await settle();
  assertEqualLocal(resolved, undefined, 'an upward drag must never dismiss the dialog');
  assertEqualLocal(dialog.style.getPropertyValue('--sheet-dy'), '0px', 'rubber-banded sheet must snap back');

  // Second gesture: past the threshold — dismissed like cancel, NEVER confirmed.
  await grabber.dispatch('pointerdown', { clientX: 100, clientY: 100, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 100, clientY: 260, pointerType: 'touch' });
  await grabber.dispatch('pointerup', {});
  await settle();
  assertEqualLocal(resolved, false, 'swipe-dismiss must resolve like cancel, never confirm');
  assertEqualLocal(dialog.open, false, 'the sheet must close past the threshold');
});

await check('state-coupled animation classes re-target cleanly under rapid toggling', async () => {
  const document = bootDom([]);

  // Sync chip: on -> off -> on settles on exactly one chip.
  const host = document.createElement('div');
  document.body.append(host);
  ui.setSyncIndicator(host, true);
  ui.setSyncIndicator(host, false);
  ui.setSyncIndicator(host, true);
  assertEqualLocal(host.querySelectorAll('.sync-chip').length, 1, 'the sync chip must re-target to a single instance');

  // Blur region: repeated placeholder/ready swaps settle on the ready state.
  const region = document.createElement('div');
  document.body.append(region);
  for (let i = 0; i < 3; i += 1) {
    ui.renderBlurPlaceholder(region, { variant: 'hero' });
    ui.markBlurReady(region);
  }
  assert(region.classList.contains('is-ready'), 'blur swaps must settle on the ready state');
  assert(!region.classList.contains('is-loading'), 'blur swaps must clear the loading state');

  // Sheet: an interrupted drag followed by a dismiss settles exactly once.
  let resolvedCount = 0;
  ui.confirmDialog({ title: 'Interrupt me', message: 'Rapid gestures.', confirmLabel: 'Confirm' })
    .then(() => {
      resolvedCount += 1;
    });
  const dialog = document.getElementById('app-dialog');
  const grabber = dialog.querySelector('.sheet-grabber');
  await grabber.dispatch('pointerdown', { clientX: 0, clientY: 0, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 0, clientY: 60, pointerType: 'touch' });
  await grabber.dispatch('pointercancel', {});
  await grabber.dispatch('pointerdown', { clientX: 0, clientY: 0, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 0, clientY: 200, pointerType: 'touch' });
  await grabber.dispatch('pointerup', {});
  await settle();
  assertEqualLocal(resolvedCount, 1, 'interrupted gestures must settle exactly once');
  assertEqualLocal(dialog.open, false, 'the interrupted-then-dismissed sheet must close');

  // Toast: dismissed mid-entrance, then re-shown — the fresh toast survives.
  const shown = toast.showToast({ message: 'First notification' });
  shown.dismiss();
  toast.showToast({ message: 'Second notification' });
  await settle(300);
  const toasts = textOf(document.getElementById('toast-region'));
  assertContains(toasts, 'Second notification', 'the fresh toast must stay visible');
  assert(!toasts.includes('First notification'), 'the interrupted toast must leave after its exit transition');
});

await check('predictive back dismisses the topmost overlay first and unwinds LIFO', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patients: { items: [PATIENT], total: 1, limit: 50, offset: 0 },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const opener = document.getElementById('patient-search');
  opener.focus();
  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  const menu = document.getElementById('command-menu');
  assert(menu.open, 'the palette must open');
  assertEqualLocal(globalThis.history.length, 2, 'opening an overlay must push one history entry');

  // Second overlay on top: the About dialog (footer control, real UI path).
  const aboutButton = document.querySelectorAll('[data-open-about]')[0];
  await aboutButton.dispatch('click');
  const dialog = document.getElementById('app-dialog');
  assert(dialog.open, 'the About dialog must stack on top');
  assertEqualLocal(globalThis.history.length, 3, 'each overlay owns one history entry');

  // Back #1: only the TOPMOST overlay closes (LIFO).
  globalThis.history.back();
  await settle();
  assertEqualLocal(dialog.open, false, 'Back must dismiss the topmost overlay first');
  assertEqualLocal(menu.open, true, 'the palette must stay open beneath it');

  // Back #2: the palette closes.
  globalThis.history.back();
  await settle();
  assertEqualLocal(menu.open, false, 'the second Back must dismiss the palette');
  assertEqualLocal(globalThis.history.length, 1, 'overlay history entries must unwind cleanly');
  assertEqualLocal(globalThis.location.href, 'http://localhost/page.html', 'URL state must be untouched');

  // UI close (Esc) consumes its own entry: no history leak.
  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  assertEqualLocal(globalThis.history.length, 2, 'reopening must push one entry');
  await document.getElementById('command-menu-input').dispatch('keydown', {
    key: 'Escape',
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  });
  await settle();
  assertEqualLocal(document.getElementById('command-menu').open, false, 'Esc must close the palette');
  assertEqualLocal(globalThis.history.length, 1, 'a UI close must consume its history entry');

  // The mobile nav drawer participates too.
  await document.getElementById('nav-toggle').dispatch('click');
  assertEqualLocal(globalThis.history.length, 2, 'the drawer must push one entry');
  globalThis.history.back();
  await settle();
  assertEqualLocal(document.getElementById('nav-toggle').getAttribute('aria-expanded'), 'false', 'Back must close the drawer');
});

await check('overlay history defers a replacement push until the pending self-back settles', async () => {
  bootDom([]);
  const overlayHistory = await import(JS + 'overlay-history.js');
  overlayHistory.resetOverlayStack();
  const originalBack = globalThis.history.back.bind(globalThis.history);
  let pendingBack = false;
  globalThis.history.back = () => {
    pendingBack = true;
  };

  const baseline = globalThis.history.length;
  const first = overlayHistory.pushOverlay(() => {});
  assertEqualLocal(globalThis.history.length, baseline + 1, 'the first overlay must push one entry');

  overlayHistory.releaseOverlay(first);
  assert(pendingBack, 'a UI close must request history.back()');

  const replacement = overlayHistory.pushOverlay(() => {});
  assertEqualLocal(
    globalThis.history.length,
    baseline + 1,
    'the replacement push must wait while the self-back is in flight',
  );

  dispatchWindowEvent('popstate', { state: null });
  assertEqualLocal(
    globalThis.history.length,
    baseline + 2,
    'the replacement push must run after the self-back popstate',
  );

  globalThis.history.back = originalBack;
  overlayHistory.resetOverlayStack();
});

await check('expanded history entries unwind through Back in LIFO order', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: CONVERSATIONS,
  });
  const document = bootDom([
    ...CHROME_IDS,
    ...PATIENT_IDS,
    ...PATIENT_TAB_FIXTURE,
    PRINT_BUTTON_FIXTURE,
  ]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const list = document.getElementById('ai-history-list');
  const summaries = list.querySelectorAll('.ai-history__summary');
  await summaries[0].dispatch('click');
  await summaries[1].dispatch('click');
  assertEqualLocal(summaries[0].getAttribute('aria-expanded'), 'true', 'first entry must expand');
  assertEqualLocal(summaries[1].getAttribute('aria-expanded'), 'true', 'second entry must expand');
  assertEqualLocal(globalThis.history.length, 3, 'each expanded entry owns one history entry');

  // Back collapses the most recently expanded entry first.
  globalThis.history.back();
  await settle();
  assertEqualLocal(summaries[1].getAttribute('aria-expanded'), 'false', 'Back must collapse the newest expansion first');
  assertEqualLocal(summaries[0].getAttribute('aria-expanded'), 'true', 'the older expansion must stay');

  globalThis.history.back();
  await settle();
  assertEqualLocal(summaries[0].getAttribute('aria-expanded'), 'false', 'the second Back must collapse the older one');
  assertEqualLocal(globalThis.history.length, 1, 'history entries must unwind cleanly');

  // A UI collapse consumes its own entry.
  await summaries[0].dispatch('click');
  assertEqualLocal(globalThis.history.length, 2, 'expanding must push one entry');
  await summaries[0].dispatch('click');
  assertEqualLocal(globalThis.history.length, 1, 'collapsing must consume its entry');
});

await check('module warm-up registers modulepreload hints on idle', async () => {
  bootDom([]);
  const href = `assets/js/warm-${Date.now()}.js`;
  prefetch.warmModules([href], { schedule: (fn) => fn() });
  const links = document.querySelectorAll('link');
  const match = links.filter(
    (link) => link.getAttribute('rel') === 'modulepreload' && link.getAttribute('href') === href,
  );
  assertEqualLocal(match.length, 1, 'the idle warm-up must add a modulepreload hint');
  // Idempotent: warming the same href twice adds one hint.
  prefetch.warmModules([href], { schedule: (fn) => fn() });
  assertEqualLocal(
    document.querySelectorAll('link').filter((link) => link.getAttribute('href') === href).length,
    1,
    'module hints must be added once per href',
  );
});

await check('hover intent prefetch warms patient-detail data and stays permission-gated', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patients: { items: [PATIENT], total: 1, limit: 20, offset: 0 },
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const card = document.getElementById('patients-region').querySelector('a');
  assert(card, 'the patient card must render');
  assertEqualLocal(card.getAttribute('data-prefetch-patient'), 'p1', 'cards must carry the prefetch hook');

  await card.dispatch('pointerenter', {});
  await settle(400); // past the ~150ms intent debounce
  const detailCalls = calls.filter((call) => call.url.includes('/api/v1/patients/p1'));
  assert(detailCalls.length >= 1, 'hover intent must warm the patient-detail data');
  assert(cache.peek(cache.keyFor('/patients/p1')) !== null, 'the warm-up must land in the in-memory cache');

  // Permission gate: without patient:read nothing may be prefetched.
  const before = calls.length;
  prefetch.warmPatientRecord('p2', NO_PATIENT_READ);
  await settle(300);
  assertEqualLocal(calls.length, before, 'no prefetch may run beyond the user permissions');
});

await check('error states use the themed 404 and connection illustrations', async () => {
  const document = bootDom([...CHROME_IDS, 'error-host']);
  const host = document.getElementById('error-host');
  const describe = () => ({ title: 'Error', message: 'Something went wrong.', retryable: false });

  ui.renderErrorState(host, { status: 404 }, { describe });
  let art = host.querySelector('.state-panel__art');
  assert(art, '404 error state missing illustration');
  assertContains(art.getAttribute('src'), 'error-404.svg', 'wrong 404 illustration');

  ui.renderErrorState(host, { status: 0 }, { describe });
  art = host.querySelector('.state-panel__art');
  assert(art, 'connection error state missing illustration');
  assertContains(art.getAttribute('src'), 'error-connection.svg', 'wrong connection illustration');

  ui.renderErrorState(host, { status: 403 }, { describe });
  assert(!host.querySelector('.state-panel__art'), '403 state should not use the outage illustration');
});

await check('theme switcher persists Light/Dark/System and follows live OS changes', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  let prefersDark = false;
  const listeners = [];
  const document = bootDom([...CHROME_IDS]);
  globalThis.matchMedia = (query) => ({
    get matches() {
      return query === '(prefers-color-scheme: dark)' ? prefersDark : false;
    },
    media: String(query),
    addEventListener: (type, listener) => {
      if (type === 'change') listeners.push(listener);
    },
    removeEventListener: () => {},
  });
  const theme = await import(`${JS}theme.js?theme-test=${Date.now()}`);
  const root = document.documentElement;
  assertEqualLocal(listeners.length, 1, 'system theme listener was not registered');

  assertEqualLocal(root.getAttribute('data-theme'), 'light', 'system default should resolve to light');
  assertEqualLocal(root.getAttribute('data-theme-mode'), 'system', 'system mode should be the default');

  theme.setTheme('light');
  assertEqualLocal(root.getAttribute('data-theme'), 'light', 'Light choice not applied');
  assertEqualLocal(store.get('medicore-theme'), 'light', 'Light choice not persisted');

  theme.setTheme('dark');
  assertEqualLocal(root.getAttribute('data-theme'), 'dark', 'Dark choice not applied');
  assertEqualLocal(store.get('medicore-theme'), 'dark', 'Dark choice not persisted');

  theme.setTheme('system');
  assertEqualLocal(root.getAttribute('data-theme-mode'), 'system', 'System choice not applied');
  assertEqualLocal(root.getAttribute('data-theme'), 'light', 'System should reflect the current light OS');
  assertEqualLocal(store.get('medicore-theme'), 'system', 'System choice not persisted');

  prefersDark = true;
  for (const listener of listeners) listener({ matches: true });
  assertEqualLocal(root.getAttribute('data-theme'), 'dark', 'System mode did not follow a live OS change');
  prefersDark = false;
  for (const listener of listeners) listener({ matches: false });
  assertEqualLocal(root.getAttribute('data-theme'), 'light', 'System mode did not follow the OS back to light');

  const switcher = theme.mountSwitcher();
  document.body.append(switcher);
  const buttons = switcher.querySelectorAll('.theme-switcher__btn');
  assertEqualLocal(buttons.length, 3, 'theme switcher must expose three modes');
  assertEqualLocal(buttons.map((button) => button.dataset.themeMode).join(','), 'light,dark,system', 'theme modes/order wrong');
  assert(buttons.every((button) => button.getAttribute('aria-label')), 'each theme button needs an accessible label');
  assert(buttons.every((button) => button.getAttribute('title')), 'each theme button needs a tooltip');
  const darkButton = buttons.find((button) => button.dataset.themeMode === 'dark');
  await darkButton.dispatch('click');
  assertEqualLocal(root.getAttribute('data-theme'), 'dark', 'switcher click did not apply Dark');
  assertEqualLocal(darkButton.getAttribute('aria-pressed'), 'true', 'active theme must be pressed');

  // A fresh module instance reads the persisted preference on a reload.
  store.set('medicore-theme', 'dark');
  const reloaded = await import(`${JS}theme.js?theme-reload=${Date.now()}`);
  assertEqualLocal(root.getAttribute('data-theme'), 'dark', 'persisted dark preference not restored on reload');
  assertEqualLocal(reloaded.getTheme().mode, 'dark', 'reloaded theme mode mismatch');
});

await check('mobile chrome keeps one compact header and moves settings into the drawer', async () => {
  const document = bootDom([
    {
      id: 'app-shell',
      class: 'app-shell',
      children: [
        {
          id: 'sidebar',
          tag: 'aside',
          class: 'sidebar',
          children: [
            {
              class: 'sidebar__head',
              children: [
                { class: 'brand', tag: 'a', children: [{ class: 'brand__mark' }, { class: 'brand__text' }] },
              ],
            },
            { id: 'site-nav', tag: 'nav', class: 'site-nav' },
            { class: 'sidebar__legal', children: [{ tag: 'button', attrs: { 'data-open-about': '' }, text: 'About' }] },
          ],
        },
        {
          id: 'app-column',
          tag: 'div',
          class: 'app-column',
          children: [
            {
              class: 'topbar',
              tag: 'header',
              children: [
                { id: 'command-menu-button', tag: 'button', class: 'command-trigger' },
                { id: 'user-area', class: 'user-area' },
              ],
            },
            { id: 'global-status' },
            { id: 'main', tag: 'main' },
          ],
        },
      ],
    },
    { id: 'nav-toggle', tag: 'button', attrs: { 'aria-expanded': 'false', 'aria-controls': 'site-nav' } },
  ]);
  let mobile = true;
  const listeners = [];
  globalThis.matchMedia = (query) => ({
    get matches() { return query === '(max-width: 959px)' ? mobile : false; },
    media: String(query),
    addEventListener: (type, listener) => { if (type === 'change') listeners.push(listener); },
    removeEventListener: () => {},
  });
  ui.initChrome({
    user: DOCTOR,
    active: 'dashboard',
    navItems: [
      { key: 'dashboard', label: 'Dashboard', href: 'dashboard.html' },
      { key: 'messages', label: 'Messages', href: 'messages.html' },
    ],
    onLogout: () => {},
  });

  const topbar = document.querySelector('.topbar');
  const sidebar = document.getElementById('sidebar');
  const settings = document.querySelector('.sidebar__settings');
  const userArea = document.getElementById('user-area');
  assert(topbar.querySelector('.mobile-brand'), 'mobile brand must be in the compact header');
  assert(topbar.querySelector('.mobile-menu-button'), 'menu button must be in the compact header');
  assert(settings.querySelector('.language-switcher'), 'language switcher must move into the mobile settings drawer');
  assert(settings.querySelector('.theme-switcher'), 'theme switcher must move into the mobile settings drawer');
  assert(settings.querySelector('.user-chip'), 'profile chip must move into the mobile settings drawer');
  assert(settings.querySelector('.user-logout'), 'logout must move into the mobile settings drawer');
  assert(!userArea.querySelector('.language-switcher'), 'mobile header must not show the language selector');
  assert(!userArea.querySelector('.theme-switcher'), 'mobile header must not show the theme selector');
  assert(!userArea.querySelector('.user-logout'), 'mobile header must not show logout');

  const toggle = document.getElementById('nav-toggle');
  const backdrop = document.getElementById('mobile-nav-backdrop');
  await toggle.dispatch('click');
  assert(sidebar.classList.contains('is-open'), 'menu must open the slide-out drawer');
  assert(backdrop.hidden === false, 'drawer backdrop must show');
  assertEqualLocal(document.getElementById('site-nav').classList.contains('is-open'), true, 'nav must open');
  await backdrop.dispatch('click');
  assert(!sidebar.classList.contains('is-open'), 'backdrop must close the drawer');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'closed drawer must report collapsed');

  await toggle.dispatch('click');
  await document.dispatch('keydown', { key: 'Escape' });
  assert(!sidebar.classList.contains('is-open'), 'Escape must close the mobile drawer');

  mobile = false;
  for (const listener of listeners) listener({ matches: false });
  assert(userArea.querySelector('.language-switcher'), 'desktop must restore the language switcher to the topbar');
  assert(userArea.querySelector('.theme-switcher'), 'desktop must restore the theme switcher to the topbar');
  assert(userArea.querySelector('.user-chip'), 'desktop must restore the profile chip to the topbar');
  assert(userArea.querySelector('.user-logout'), 'desktop must restore logout to the topbar');
});

await check('mobile right swipe pulls the navigation drawer open', async () => {
  const document = bootDom([
    {
      id: 'app-shell',
      class: 'app-shell',
      children: [
        {
          id: 'sidebar',
          tag: 'aside',
          class: 'sidebar',
          children: [
            {
              class: 'sidebar__head',
              children: [
                { class: 'brand', tag: 'a', children: [{ class: 'brand__mark' }, { class: 'brand__text' }] },
              ],
            },
            { id: 'site-nav', tag: 'nav', class: 'site-nav' },
            { class: 'sidebar__legal', children: [{ tag: 'button', attrs: { 'data-open-about': '' }, text: 'About' }] },
          ],
        },
        {
          id: 'app-column',
          tag: 'div',
          class: 'app-column',
          children: [
            {
              class: 'topbar',
              tag: 'header',
              children: [
                { id: 'command-menu-button', tag: 'button', class: 'command-trigger' },
                { id: 'user-area', class: 'user-area' },
              ],
            },
            { id: 'global-status' },
            { id: 'main', tag: 'main' },
          ],
        },
      ],
    },
    { id: 'nav-toggle', tag: 'button', attrs: { 'aria-expanded': 'false', 'aria-controls': 'site-nav' } },
  ]);
  let mobile = true;
  globalThis.matchMedia = (query) => ({
    get matches() { return query === '(max-width: 959px)' ? mobile : false; },
    media: String(query),
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  ui.initChrome({
    user: DOCTOR,
    active: 'dashboard',
    navItems: [{ key: 'dashboard', label: 'Dashboard', href: 'dashboard.html' }],
    onLogout: () => {},
  });

  const toggle = document.getElementById('nav-toggle');
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('mobile-nav-backdrop');
  const main = document.getElementById('main');

  // A vertical scroll starting at the edge must not open the drawer.
  await document.dispatch('touchstart', {
    touches: [{ clientX: 6, clientY: 200 }],
    target: main,
  });
  await document.dispatch('touchmove', {
    touches: [{ clientX: 7, clientY: 280 }],
    preventDefault() {},
  });
  await document.dispatch('touchend', { changedTouches: [{ clientX: 7, clientY: 280 }] });
  assert(!sidebar.classList.contains('is-open'), 'vertical edge drag must not open the drawer');

  // A short right swipe below the threshold must not open it.
  await document.dispatch('touchstart', {
    touches: [{ clientX: 120, clientY: 300 }],
    target: main,
  });
  await document.dispatch('touchmove', {
    touches: [{ clientX: 142, clientY: 302 }],
    preventDefault() {},
  });
  await document.dispatch('touchend', { changedTouches: [{ clientX: 142, clientY: 302 }] });
  assert(!sidebar.classList.contains('is-open'), 'short swipe must not open the drawer');

  // A clear rightward swipe from page content opens the drawer (mobile back
  // gesture conflicts are avoided by not requiring an extreme-edge start).
  const baselineHistory = globalThis.history.length;
  let prevented = false;
  await document.dispatch('touchstart', {
    touches: [{ clientX: 120, clientY: 300 }],
    target: main,
  });
  await document.dispatch('touchmove', {
    touches: [{ clientX: 132, clientY: 301 }],
    preventDefault() { prevented = true; },
  });
  await document.dispatch('touchmove', {
    touches: [{ clientX: 210, clientY: 302 }],
    preventDefault() {},
  });
  await document.dispatch('touchend', { changedTouches: [{ clientX: 210, clientY: 302 }] });
  assert(prevented, 'horizontal right swipe must prevent default scrolling');
  assert(sidebar.classList.contains('is-open'), 'right swipe must open the drawer');
  assert(backdrop.hidden === false, 'swipe-open must show the backdrop');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'swipe-open must update aria-expanded');
  assertEqualLocal(document.getElementById('site-nav').classList.contains('is-open'), true, 'swipe-open must show the nav');
  assertEqualLocal(globalThis.history.length, baselineHistory + 1, 'swipe-open must push one overlay history entry');
  await backdrop.dispatch('click');
  assert(!sidebar.classList.contains('is-open'), 'backdrop must close the swipe-opened drawer');
  assertEqualLocal(globalThis.history.length, baselineHistory, 'closing the swipe-opened drawer must consume its history entry');

  // Edge swipes still work too.
  await document.dispatch('touchstart', {
    touches: [{ clientX: 10, clientY: 300 }],
    target: main,
  });
  await document.dispatch('touchmove', {
    touches: [{ clientX: 70, clientY: 302 }],
    preventDefault() {},
  });
  await document.dispatch('touchend', { changedTouches: [{ clientX: 70, clientY: 302 }] });
  assert(sidebar.classList.contains('is-open'), 'edge swipe right must open the drawer');
  await backdrop.dispatch('click');

  // Pointer-based mouse drag also works on a narrow window (emulated touch / desktop narrow).
  await document.dispatch('pointerdown', {
    pointerType: 'mouse',
    button: 0,
    clientX: 6,
    clientY: 320,
    target: main,
  });
  await document.dispatch('pointermove', {
    pointerType: 'mouse',
    clientX: 80,
    clientY: 321,
    preventDefault() {},
  });
  await document.dispatch('pointerup', { pointerType: 'mouse', clientX: 80, clientY: 321 });
  assert(sidebar.classList.contains('is-open'), 'narrow-window pointer swipe must open the drawer');
  await backdrop.dispatch('click');

  // Desktop widths must ignore the edge gesture.
  mobile = false;
  await document.dispatch('touchstart', {
    touches: [{ clientX: 8, clientY: 300 }],
    target: main,
  });
  await document.dispatch('touchmove', {
    touches: [{ clientX: 90, clientY: 302 }],
    preventDefault() {},
  });
  await document.dispatch('touchend', { changedTouches: [{ clientX: 90, clientY: 302 }] });
  assert(!sidebar.classList.contains('is-open'), 'desktop width must not open the drawer on right swipe');
});

report();
