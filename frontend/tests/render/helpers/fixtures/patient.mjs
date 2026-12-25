import { DOCTOR } from './staff.mjs';
import { AI_IDS } from './ai.mjs';

const PATIENT_WRITER = {
  ...DOCTOR,
  permissions: [...DOCTOR.permissions, 'patient:write', 'followup:read', 'followup:write'],
};

const PATIENT_IDS = [
  'page-body',
  'patient-heading',
  'patient-avatar',
  'demographics-region',
  'summary-region',
  'lab-trends-region',
  'labs-region',
  'prescriptions-region',
  'encounters-region',
  'outcomes-region',
  'print-status',
  'print-record',
  'remove-patient',
  ...AI_IDS,
];

const PRINT_BUTTON_FIXTURE = {
  id: 'print-patient-record',
  tag: 'button',
  attrs: { type: 'button', 'aria-describedby': 'print-status' },
};

const PATIENT_TAB_FIXTURE = [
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
        id: 'tab-timeline',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-timeline', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Timeline',
      },
      {
        id: 'tab-labs',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-labs', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Labs',
      },
      {
        id: 'tab-prescriptions',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-prescriptions', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Prescriptions',
      },
      {
        id: 'tab-encounters',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-encounters', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Encounters',
      },
      {
        id: 'tab-outcomes',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-outcomes', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Outcomes',
      },
      {
        id: 'tab-followups',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-followups', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Follow-ups',
      },
      {
        id: 'tab-ai-patient',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-ai-patient', 'aria-selected': 'false', tabindex: '-1' },
        text: 'AI Patient',
      },
    ],
  },
  { id: 'panel-summary', class: 'tab-panel', attrs: { role: 'tabpanel' } },
  { id: 'panel-timeline', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-labs', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-prescriptions', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-encounters', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-outcomes', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-followups', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-ai-patient', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
];

export { PATIENT_WRITER, PATIENT_IDS, PRINT_BUTTON_FIXTURE, PATIENT_TAB_FIXTURE };
