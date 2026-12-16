import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import LabelStation from './components/LabelStation.jsx'
import CountStation from './components/CountStation.jsx'
import EmployeeFormsPage from './components/EmployeeFormsPage.jsx'
import PasswordLinkPage from './components/PasswordLinkPage.jsx'
import { ToastProvider } from './components/Toast.jsx'
import { ROUTER_BASENAME, IS_LABEL_STATION_URL, IS_COUNT_STATION_URL, IS_EMPLOYEE_FORMS_URL, IS_PASSWORD_LINK_URL } from './frontEnd.js'
import { installSessionGuard } from './session.js'
import './index.css'
import { installSelectMenus } from './selectMenu.js'

// Every <select> in the app opens the styled menu (see selectMenu.js).
installSelectMenus()

installSessionGuard()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter basename={ROUTER_BASENAME}>
      <ToastProvider>
        {/* /labels: always-on labels station on a front end device — no sign-in, no app shell.
            /counting: always-on count station on a front end device — no sign-in, no app shell.
            /forms/<token>: an employee's private forms link — no sign-in, no app shell.
            /password/#<token>: choosing a password from an emailed link — no sign-in, no app shell. */}
        {IS_PASSWORD_LINK_URL ? <PasswordLinkPage /> : IS_EMPLOYEE_FORMS_URL ? <EmployeeFormsPage /> : IS_LABEL_STATION_URL ? <LabelStation /> : IS_COUNT_STATION_URL ? <CountStation /> : <App />}
      </ToastProvider>
    </BrowserRouter>
  </React.StrictMode>
)
