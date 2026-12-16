// Path the app is served under: '' at the site root, '/staff' when built with base '/staff/'.
export const APP_BASE = import.meta.env.BASE_URL.replace(/\/$/, '')

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const BASE_PATTERN = escapeRegExp(APP_BASE)

export const appPath = path => `${APP_BASE}${path}`

// Front end devices use their own address: /front (keypad sign-in only).
// The router's basename is picked once per page load, so every in-app link
// (navigate('/orders') etc.) stays on its own side. Crossing sides is a full
// page load via goToFrontEnd / goToBackEnd.
export const FRONT_END_BASE = appPath('/front')
export const BACK_END_BASE = APP_BASE

export const IS_FRONT_END_URL = new RegExp(`^${BASE_PATTERN}/front(/|$)`).test(window.location.pathname)

export const ROUTER_BASENAME = IS_FRONT_END_URL ? FRONT_END_BASE : BACK_END_BASE || '/'

// /labels: the labels station (LabelStation.jsx), started from main.jsx instead of App.
export const LABEL_STATION_PATH = appPath('/labels')
export const IS_LABEL_STATION_URL = new RegExp(`^${BASE_PATTERN}/labels(/|$)`).test(window.location.pathname)

// /counting: the count station (CountStation.jsx), started from main.jsx instead of App.
export const COUNT_STATION_PATH = appPath('/counting')
export const IS_COUNT_STATION_URL = new RegExp(`^${BASE_PATTERN}/counting(/|$)`).test(window.location.pathname)

// /forms/<token>: an employee filling in their forms from a private link (EmployeeFormsPage.jsx), no sign-in.
export const EMPLOYEE_FORMS_PATTERN = new RegExp(`^${BASE_PATTERN}/forms/([A-Za-z0-9_-]+)/?$`)
export const IS_EMPLOYEE_FORMS_URL = EMPLOYEE_FORMS_PATTERN.test(window.location.pathname)

// /password/#<token>: choosing a password from an emailed link (PasswordLinkPage.jsx), no sign-in.
export const IS_PASSWORD_LINK_URL = new RegExp(`^${BASE_PATTERN}/password/?$`).test(window.location.pathname)

export function goToFrontEnd() {
  window.location.replace(`${FRONT_END_BASE}/`)
}

export function goToBackEnd() {
  window.location.replace(`${BACK_END_BASE}/`)
}
