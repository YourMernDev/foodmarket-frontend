// Front end devices use their own address: /staff/front (keypad sign-in only).
// The router's basename is picked once per page load, so every in-app link
// (navigate('/orders') etc.) stays on its own side. Crossing sides is a full
// page load via goToFrontEnd / goToBackEnd.
export const FRONT_END_BASE = '/staff/front'
export const BACK_END_BASE = '/staff'

export const IS_FRONT_END_URL = /^\/staff\/front(\/|$)/.test(window.location.pathname)

export const ROUTER_BASENAME = IS_FRONT_END_URL ? FRONT_END_BASE : BACK_END_BASE

// /staff/labels: the labels station (LabelStation.jsx), started from main.jsx instead of App.
export const LABEL_STATION_PATH = '/staff/labels'
export const IS_LABEL_STATION_URL = /^\/staff\/labels(\/|$)/.test(window.location.pathname)

// /staff/forms/<token>: an employee filling in their forms from a private link (EmployeeFormsPage.jsx), no sign-in.
export const IS_EMPLOYEE_FORMS_URL = /^\/staff\/forms\/[A-Za-z0-9_-]+\/?$/.test(window.location.pathname)

export function goToFrontEnd() {
  window.location.replace(`${FRONT_END_BASE}/`)
}

export function goToBackEnd() {
  window.location.replace(`${BACK_END_BASE}/`)
}
