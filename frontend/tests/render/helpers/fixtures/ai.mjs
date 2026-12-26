const AI_ANSWER = {
  answer: 'The latest haemoglobin is 13.5 g/dL.\n\nIt is within the recorded reference range.',
  used_tools: ['get_patient_lab_results'],
  citations: [{ type: 'lab_result', id: 'LAB-0001' }],
  model: 'model-1',
  ai_generated: true,
};

const AI_GENERAL_ANSWER = {
  answer: 'One patient is on metformin.\n\nThe record consulted is listed below.',
  used_tools: ['search_authorized_patients', 'get_recent_prescriptions'],
  citations: [
    { type: 'patient', id: 'p1', label: 'Ann Test', detail: 'MRN-0001' },
    { type: 'prescription', id: 'rx1', label: 'Metformin', detail: 'Ann Test · MRN-0001 · active' },
  ],
  model: 'model-1',
  ai_generated: true,
};

const AI_MARKDOWN_ANSWER = {
  answer: [
    '**Обобщение:** 2-ма пациенти с отклонения в калия (K) — и двамата с повишени стойности.',
    '',
    '| Пациент | Тест | Стойност | Флаг |',
    '|---|---|---|---|',
    '| 5340c8c2-… | K | **6.1 mmol/L** | **високо ↑** |',
    '| 9f2c11aa-… | K | **5.9 mmol/L** | **високо ↑** |',
    '',
    '### Records consulted',
    '',
    '- 5340c8c2-…',
    '- 9f2c11aa-…',
  ].join('\n'),
  used_tools: ['find_patients_by_lab'],
  citations: [{ type: 'patient', id: 'p1' }],
  model: 'model-1',
  ai_generated: true,
};

const minutesAgo = (n) => new Date(Date.now() - n * 60 * 1000).toISOString();

const CONVERSATIONS = {
  items: [
    {
      id: 'c1',
      patient_id: 'p1',
      question: 'What is the latest haemoglobin?',
      answer: 'The latest haemoglobin is 13.5 g/dL.\n\nIt is within the recorded reference range.',
      used_tools: ['get_patient_lab_results'],
      citations: [{ type: 'patient', id: 'p1' }, { type: 'lab_result', id: 'LAB-0001' }],
      model: 'model-1',
      created_at: minutesAgo(5),
    },
    {
      id: 'c2',
      patient_id: null,
      question: 'Which patients are on metformin?',
      answer: 'One patient is on metformin.',
      used_tools: ['find_patients_by_medication'],
      citations: [],
      model: 'model-1',
      created_at: minutesAgo(90),
    },
  ],
  total: 2,
  limit: 20,
  offset: 0,
};

const EMPTY_CONVERSATIONS = { items: [], total: 0, limit: 20, offset: 0 };

const THREADS = {
  items: [
    {
      id: 'thread-1',
      patient_id: null,
      title: 'What is the latest haemoglobin?',
      pinned: false,
      message_count: 2,
      created_at: minutesAgo(5),
      updated_at: minutesAgo(5),
    },
    {
      id: 'thread-2',
      patient_id: null,
      title: 'Which patients are on metformin?',
      pinned: false,
      message_count: 2,
      created_at: minutesAgo(90),
      updated_at: minutesAgo(90),
    },
  ],
  total: 2,
  limit: 20,
  offset: 0,
};

const EMPTY_THREADS = { items: [], total: 0, limit: 20, offset: 0 };

const THREAD_MESSAGES = {
  'thread-1': {
    items: [
      {
        id: 'msg-1a',
        role: 'user',
        content: 'What is the latest haemoglobin?',
        source: 'typed',
        used_tools: [],
        citations: [],
        model: null,
        created_at: minutesAgo(6),
      },
      {
        id: 'msg-1b',
        role: 'assistant',
        content: 'The latest haemoglobin is 13.5 g/dL.\n\nIt is within the recorded reference range.',
        source: 'typed',
        used_tools: ['get_patient_lab_results'],
        citations: [{ type: 'patient', id: 'p1' }, { type: 'lab_result', id: 'LAB-0001' }],
        model: 'model-1',
        created_at: minutesAgo(5),
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  },
  'thread-2': {
    items: [
      {
        id: 'msg-2a',
        role: 'user',
        content: 'Which patients are on metformin?',
        source: 'typed',
        used_tools: [],
        citations: [],
        model: null,
        created_at: minutesAgo(91),
      },
      {
        id: 'msg-2b',
        role: 'assistant',
        content: 'One patient is on metformin.',
        source: 'typed',
        used_tools: ['find_patients_by_medication'],
        citations: [],
        model: 'model-1',
        created_at: minutesAgo(90),
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  },
};

const AI_PAGE_IDS = [
  'page-body',
  'ai-workspace',
  'ai-rail-backdrop',
  'ai-suggestions',
  'ai-response-region',
  'ai-question-form',
  'ai-question',
  'ai-question-error',
  'ai-submit',
  'ai-stop',
  'ai-composer-box',
  'ai-composer-actions',
  'ai-pinned-section',
  'ai-pinned-list',
  'ai-recent-heading',
  'ai-load-more',
  'ai-sidebar-collapse',
  'ai-new-chat-top',
  'ai-chat-scroll',
  'ai-voice-button',
  'ai-voice-surface-host',
  'ai-voice-preview',
  'ai-status',
  'ai-history',
  'ai-history-list',
  'ai-history-clear',
  'ai-history-search',
  'ai-history-status',
  'ai-history-toggle',
  { id: 'ai-rail-collapse', tag: 'button' },
  { id: 'ai-reading-toggle', tag: 'button', attrs: { 'aria-pressed': 'false' }, children: [{ tag: 'span', class: 'ai-reading-toggle__label', text: 'Expand view' }] },
  'ai-history-close',
  'ai-new-conversation',
];

const AI_IDS = [
  'ai-panel',
  'ai-patient-context',
  'ai-chat-scroll',
  'ai-history-count',
  {
    id: 'ai-expand-view',
    tag: 'button',
    attrs: { type: 'button', 'aria-pressed': 'false', 'aria-label': 'Expand view' },
    children: [{ tag: 'span', class: 'ai-patient-expand__label', text: 'Expand view' }],
  },
  'ai-question-form',
  'ai-question',
  'ai-question-error',
  'ai-composer-box',
  'ai-composer-actions',
  'ai-submit',
  'ai-stop',
  'ai-voice-button',
  'ai-voice-surface-host',
  'ai-voice-help',
  'ai-status',
  'ai-response-region',
  'ai-quick-actions',
  'ai-quick-note',
  'ai-history',
  'ai-history-list',
];

export { AI_ANSWER, AI_GENERAL_ANSWER, AI_MARKDOWN_ANSWER, minutesAgo, CONVERSATIONS, EMPTY_CONVERSATIONS, THREADS, EMPTY_THREADS, THREAD_MESSAGES, AI_PAGE_IDS, AI_IDS };
