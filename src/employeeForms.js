// Forms a manager can put in an employee forms packet (Time Clock → Employees → Send forms).
// Ids must match ONBOARDING_FORM_TYPES in staff-api/index.php.
export const EMPLOYEE_FORM_TYPES = [
  { id: 'w4', label: 'W-4 (tax withholding)', hint: 'Federal income tax withholding' },
  { id: 'application', label: 'Employment application', hint: 'Contact info, availability, work history' },
  { id: 'direct_deposit', label: 'Direct deposit', hint: 'Bank account for pay' },
  { id: 'i9_section1', label: 'I-9 Section 1', hint: 'Employee part — you still check the original documents in person' },
  { id: 'emergency_contact', label: 'Emergency contact', hint: 'Who to call in an emergency' },
  { id: 'photo_id', label: 'Photo ID upload', hint: "Driver's license, state ID or passport" },
  { id: 'ssn_card', label: 'Social Security card upload', hint: 'Photo of the card' },
  { id: 'custom', label: 'Custom questions', hint: 'Write your own questions — anything else you need from them' },
]

// Answer types for custom questions (match EMPLOYEE_FORMS_CUSTOM_TYPES in staff-api/employee-forms.php).
export const CUSTOM_QUESTION_TYPES = [
  { id: 'text', label: 'Short answer' },
  { id: 'textarea', label: 'Long answer' },
  { id: 'yesno', label: 'Yes / No' },
  { id: 'choice', label: 'Pick one' },
  { id: 'checkboxes', label: 'Pick several' },
  { id: 'date', label: 'Date' },
  { id: 'number', label: 'Number' },
  { id: 'file', label: 'Photo or PDF upload' },
]
export const CUSTOM_QUESTIONS_MAX = 20

export const employeeFormLabel = id => EMPLOYEE_FORM_TYPES.find(f => f.id === id)?.label || id

export const EMPLOYEE_FORMS_LINK_EXPIRY = [
  { hours: 24, label: '24 hours' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '7 days' },
]
