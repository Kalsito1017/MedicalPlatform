// responsive render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { LABS, PATIENT, PRESCRIPTIONS, SUMMARY } from './helpers/fixtures/clinical.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { PATIENT_TAB_FIXTURE } from './helpers/fixtures/patient.mjs';

await check('long compound names render wrap-safe in cards/header; pagination keeps thumb targets', async () => {
  // The real seed's longest compound name (long MRN variant included).
  const LONG_NAME = 'Александър-Константин Димитров-Стоянов';
  const LONG_PATIENT = {
    id: 'p13',
    mrn: 'REC-0013-EXTRA-LONG-RECORD-NUMBER-000013',
    display_name: LONG_NAME,
    given_name: 'Александър-Константин',
    family_name: 'Димитров-Стоянов',
    date_of_birth: '1949-04-22',
    sex: 'M',
    };

  // Patient card (patients list): full name, wrap class applied.
  globalThis.fetch = makeFetch({ patients: { items: [LONG_PATIENT], total: 42, limit: 20, offset: 0 } });
  let document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const nameNode = document.getElementById('patients-region').querySelector('.patient-card__name');
  assert(nameNode, 'the patient card name node must render');
  assertContains(nameNode.textContent, LONG_NAME, 'the full long name must render, untruncated');
  assert(nameNode.classList.contains('patient-card__name'), 'the card name must keep its wrap class');
  const mrnNode = document.getElementById('patients-region').querySelector('.patient-card__mrn');
  assertContains(mrnNode.textContent, 'REC-0013-EXTRA-LONG-RECORD-NUMBER-000013', 'the full MRN must render');

  // Pagination page buttons carry hit-slop: >=44px effective thumb targets
  // (the numbered buttons are visually ~38x34px).
  const pageButtons = document.getElementById('patients-region').querySelectorAll('.btn-page');
  assert(pageButtons.length > 0, 'pagination page buttons must render');
  for (const button of pageButtons) {
    assert(button.classList.contains('hit-slop'), 'every pagination page button must carry hit-slop');
  }

  // Patient header: full name in the heading, wrap utility applied.
  globalThis.fetch = makeFetch({
    patient: LONG_PATIENT,
    summary: { ...SUMMARY, patient: LONG_PATIENT },
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  document = bootDom([...CHROME_IDS, 'page-body', 'patient-heading', 'patient-avatar', 'demographics-region', 'summary-region', 'labs-region', 'prescriptions-region', 'encounters-region']);
  globalThis.location.search = '?id=p13';
  await freshPage('patient.js');
  await settle();

  const heading = document.getElementById('patient-heading');
  assertContains(heading.textContent, LONG_NAME, 'the full long name must render in the patient header');
  assert(heading.classList.contains('text-break'), 'the patient heading must carry the wrap utility');
  assertContains(textOf(document.getElementById('demographics-region')), 'REC-0013-EXTRA-LONG-RECORD-NUMBER-000013', 'the full MRN must render in the header');
});

await check('narrow-width structure: card-stacked tables and labelled keyboard-focusable scroll regions', async () => {
  // The shim has no layout: this asserts the responsive class/attribute
  // CONTRACT that the phone CSS keys off (table-stack at ≤620px, scroll
  // regions focusable for keyboards/TV remotes). Real 320–430px layout is
  // browser-verified (see the checklist in DESIGN.md).
  globalThis.fetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  const document = bootDom([...CHROME_IDS, 'page-body', 'patient-heading', 'patient-avatar', 'demographics-region', 'summary-region', 'labs-region', 'prescriptions-region', 'encounters-region', ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  const scroller = document.getElementById('labs-region').querySelector('.table-scroll');
  assert(scroller, 'the labs table must live in a horizontal scroll container');
  assertEqualLocal(scroller.getAttribute('role'), 'region', 'the scroll container must be a labelled region');
  assertEqualLocal(scroller.getAttribute('tabindex'), '0', 'the scroll container must be keyboard/remote focusable');
  assertEqualLocal(scroller.getAttribute('aria-label'), 'Lab results', 'the scroll container must carry an accessible name');
  const table = scroller.querySelector('table');
  assert(table.classList.contains('table-stack'), 'data tables must carry the ≤620px card-stacking class');
});

report();
