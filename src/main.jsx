import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import LabelStation from './components/LabelStation.jsx'
import EmployeeFormsPage from './components/EmployeeFormsPage.jsx'
import PasswordLinkPage from './components/PasswordLinkPage.jsx'
import { ToastProvider } from './components/Toast.jsx'
import { ROUTER_BASENAME, IS_LABEL_STATION_URL, IS_EMPLOYEE_FORMS_URL, IS_PASSWORD_LINK_URL } from './frontEnd.js'
import { installSessionGuard } from './session.js'
import './index.css'

installSessionGuard()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter basename={ROUTER_BASENAME}>
      <ToastProvider>
        {/* /labels: always-on labels station on a front end device — no sign-in, no app shell.
            /forms/<token>: an employee's private forms link — no sign-in, no app shell.
            /password/#<token>: choosing a password from an emailed link — no sign-in, no app shell. */}
        {IS_PASSWORD_LINK_URL ? <PasswordLinkPage /> : IS_EMPLOYEE_FORMS_URL ? <EmployeeFormsPage /> : IS_LABEL_STATION_URL ? <LabelStation /> : <App />}
      </ToastProvider>
    </BrowserRouter>
  </React.StrictMode>
)
