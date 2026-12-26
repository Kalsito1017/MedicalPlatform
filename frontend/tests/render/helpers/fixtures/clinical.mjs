const PATIENT = {
  id: 'p1',
  mrn: 'MRN-0001',
  display_name: 'Ann Test',
  given_name: 'Ann',
  family_name: 'Test',
  date_of_birth: '1980-05-04',
  sex: 'F',
};

const SUMMARY = {
  patient: PATIENT,
  encounters: [{ id: 'e1', encounter_type: 'office_visit', occurred_at: '2026-09-14', summary: 'Routine follow-up.' }],
  latest_labs: [{ test_name: 'Haemoglobin', value_num: '13.5', unit: 'g/dL', collected_at: '2026-09-14' }],
  active_prescriptions: [{ medication_name: 'Amoxicillin', dose_amount: '500', dose_unit: 'mg', route: 'Oral' }],
};

const LABS = {
  items: [
    {
      id: 'l1',
      test_code: 'HGB',
      test_name: 'Haemoglobin',
      value_num: '13.5',
      unit: 'g/dL',
      ref_low: '12.0',
      ref_high: '17.0',
      status: 'normal',
      collected_at: '2026-09-14',
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
};

const LAB_TRENDS = {
  patient_id: 'p1',
  window_days: 365,
  series: [
    {
      test_code: 'HGB',
      test_name: 'Haemoglobin',
      unit: 'g/dL',
      ref_low: '12.0',
      ref_high: '17.0',
      points: [
        { collected_at: '2026-08-01', value_num: '11.8', flag: 'low' },
        { collected_at: '2026-09-14', value_num: '13.5', flag: 'normal' },
      ],
      abnormal_count: 1,
    },
    {
      test_code: 'GLU',
      test_name: 'Fasting glucose',
      unit: 'mg/dL',
      ref_low: '70.0',
      ref_high: '99.0',
      points: [
        { collected_at: '2026-07-01', value_num: '104.0', flag: 'high' },
        { collected_at: '2026-09-14', value_num: '92.0', flag: 'normal' },
      ],
      abnormal_count: 1,
    },
  ],
  truncated: false,
};

const PRESCRIPTIONS = {
  items: [
    {
      id: 'rx1',
      medication_name: 'Amoxicillin',
      dose_amount: '500',
      dose_unit: 'mg',
      route: 'Oral',
      frequency: 'Three times daily',
      status: 'active',
      start_date: '2026-09-14',
      end_date: null,
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
};

const ENCOUNTERS = {
  items: [
    {
      id: 'e1',
      patient_id: 'p1',
      occurred_at: '2026-09-14T09:30:00Z',
      encounter_type: 'office_visit',
      summary: 'Routine follow-up.',
      weight_kg: '70.50',
      height_cm: '165.00',
    },
  ],
  total: 1,
  limit: 100,
  offset: 0,
};

const PATIENT_DIAGNOSES = {
  items: [
    {
      id: 'dx1',
      code: 'I10',
      name: 'Hypertension',
      status: 'active',
      onset_date: null,
      code_description: 'ЕСЕНЦИАЛНА [ПЪРВИЧНА] ХИПЕРТОНИЯ',
      code_description_en: 'Essential (primary) hypertension',
      code_status: 'confirmed',
      code_version: 'NCPHA-2026-08-06 + 2025/2026 updates',
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
};

export { PATIENT, SUMMARY, LABS, LAB_TRENDS, PRESCRIPTIONS, ENCOUNTERS, PATIENT_DIAGNOSES };
