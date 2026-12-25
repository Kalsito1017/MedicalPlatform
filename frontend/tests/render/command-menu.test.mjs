// command menu render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, freshPage, scrollIntoViewCalls, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { PATIENT } from './helpers/fixtures/clinical.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { DOCTOR } from './helpers/fixtures/staff.mjs';

await check('command menu opens with the keyboard shortcut, filters, and runs a command', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patients: { items: [PATIENT], total: 1, limit: 50, offset: 0 },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const opener = document.getElementById('patient-search');
  opener.focus();

  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  const dialog = document.getElementById('command-menu');
  assert(dialog && dialog.open, 'Cmd+K must open the command palette');
  assertEqualLocal(document.activeElement, document.getElementById('command-menu-input'), 'the palette input must take focus');

  const input = document.getElementById('command-menu-input');
  input.value = 'pat';
  await input.dispatch('input');
  const filtered = textOf(document.getElementById('command-menu-list'));
  assertContains(filtered, 'Go to Patients', 'the navigation command must match');
  assertContains(filtered, 'Go to patient Ann Test', 'the patient command must match');

  // Navigation rows are actions, not page-filename listings. Patient rows may
  // still carry their MRN hint, but no option hint may be a .html path.
  const hints = document.getElementById('command-menu-list').querySelectorAll('.command-menu__option-hint');
  for (const hint of hints) {
    assert(!/\.html$/.test(textOf(hint)), `navigation hint must not expose a page path: ${textOf(hint)}`);
  }

  input.value = 'zzzzz';
  await input.dispatch('input');
  assertContains(textOf(document.getElementById('command-menu-list')), 'No matches', 'the empty state is missing');

  input.value = 'go to patients';
  await input.dispatch('input');
  const enter = {
    key: 'Enter',
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  await input.dispatch('keydown', enter);
  assert(enter.prevented, 'Enter must be intercepted by the palette');
  assertEqualLocal(globalThis.location.redirectedTo, 'patients.html', 'running the command must navigate');
  assertEqualLocal(dialog.open, false, 'the palette must close after running a command');
});

await check('command menu lists bounded patient entries, closes on Esc, and shows real shortcuts', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patients: { items: [PATIENT], total: 130, limit: 50, offset: 0 },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const opener = document.getElementById('patient-search');
  opener.focus();
  await document.dispatch('keydown', { key: 'k', ctrlKey: true, preventDefault() {} });
  await settle(); // the bounded patient fetch lands lazily on open

  const listText = textOf(document.getElementById('command-menu-list'));
  assertContains(listText, 'Go to patient Ann Test', 'patient entries are missing');
  assertContains(listText, 'of 130 patients', 'the bounded patient note is missing');
  const paletteFetch = calls.find((call) => call.url.includes('/api/v1/patients') && call.url.includes('limit=50'));
  assert(paletteFetch, 'the palette must fetch a bounded patient list');

  // Esc closes the palette and restores focus to the opener.
  const input = document.getElementById('command-menu-input');
  const esc = {
    key: 'Escape',
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  await input.dispatch('keydown', esc);
  assert(esc.prevented, 'Esc must be intercepted by the palette');
  assertEqualLocal(document.getElementById('command-menu').open, false, 'Esc must close the palette');
  assertEqualLocal(document.activeElement, opener, 'focus must return to the opener');

  // The "Keyboard shortcuts" command lists only real keybindings.
  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  const inputAgain = document.getElementById('command-menu-input');
  inputAgain.value = 'keyboard';
  await inputAgain.dispatch('input');
  await inputAgain.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  await settle();
  const shortcuts = textOf(document.getElementById('app-dialog-body'));
  assertContains(shortcuts, 'Command menu', 'shortcut list must cover the palette');
  assertContains(shortcuts, 'Shift', 'shortcut list must cover Shift+Enter');
  assertContains(shortcuts, 'Enter', 'shortcut list must cover Enter');
  assertContains(shortcuts, 'Esc', 'shortcut list must cover Esc');
});

await check('command menu arrows scroll the NEW active option into view with block:nearest', async () => {
  // Long filtered list: the active option must follow the arrows via
  // scrollIntoView({block:'nearest'}) (the fix in command-menu.js renderList).
  const names = [
    'Елена Георгиева',
    'Иван Петров',
    'Александър-Константин Димитров-Стоянов',
    'Мария Иванова',
    'Антоанета Иванова-Петрова',
  ];
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patients: {
      items: names.map((display_name, index) => ({
        id: `pg${index + 1}`,
        mrn: `REC-00${index + 1}`,
        display_name,
            })),
      total: names.length,
      limit: 50,
      offset: 0,
    },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  await settle(); // the bounded patient list lands lazily on open

  const input = document.getElementById('command-menu-input');
  input.value = 'go to patient';
  await input.dispatch('input'); // a long filtered list (nav + all patients)

  const options = document.getElementById('command-menu-list').querySelectorAll('.command-menu__option');
  assert(options.length >= 5, `the filtered list must be long enough to need following (got ${options.length})`);

  const scrollCalls = scrollIntoViewCalls();
  scrollCalls.length = 0; // record from the arrow moves only

  await input.dispatch('keydown', { key: 'ArrowDown', preventDefault() {} });
  assertEqualLocal(scrollCalls.length, 1, 'ArrowDown must scroll the active option exactly once');
  assertEqualLocal(scrollCalls[0].node.getAttribute('id'), 'command-menu-option-1', 'first ArrowDown must follow the NEW active option');
  assertEqualLocal(scrollCalls[0].options && scrollCalls[0].options.block, 'nearest', 'the follow scroll must use block: nearest (no jump when already in view)');

  await input.dispatch('keydown', { key: 'ArrowDown', preventDefault() {} });
  assertEqualLocal(scrollCalls.length, 2, 'the second ArrowDown must scroll exactly once more');
  assertEqualLocal(scrollCalls[1].node.getAttribute('id'), 'command-menu-option-2', 'second ArrowDown must follow the NEW active option');
  assertEqualLocal(scrollCalls[1].options && scrollCalls[1].options.block, 'nearest', 'the follow scroll must stay {block: nearest}');

  assertEqualLocal(input.getAttribute('aria-activedescendant'), 'command-menu-option-2', 'aria-activedescendant must follow the arrows');

  // Mouse path: running an option by click closes the palette and must not
  // trigger any selection scrolling (the follow is an arrow-key affordance).
  scrollCalls.length = 0;
  const active = document.getElementById('command-menu-list').querySelector('#command-menu-option-2');
  await active.dispatch('click');
  assertEqualLocal(scrollCalls.length, 0, 'a mouse click must not trigger selection scrolling');
  assertEqualLocal(document.getElementById('command-menu').open, false, 'the palette must close after running the command');
});

report();
