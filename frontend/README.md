# Lalji Mehrotra Technical Institute Attendance System — Frontend

React 18 + Vite frontend for the LMTI Attendance System. All data is **mock data**
behind a service layer — no Firebase, Firestore, or IoT hardware is wired up yet.
Every service lives in `src/services/` (plus `src/features/auth/services/authService.js`)
and is marked with `// TODO(firebase)` where the real backend will plug in, so the
UI never imports mock data directly and can later swap services for Firebase calls
without page changes.

## Run it

Zero setup — just install and run:

```bash
cd frontend
npm install
npm run dev
```

Opens at the Vite dev URL (usually http://localhost:5173). `npm run build`
produces a production build in `dist/` (Netlify-ready via `netlify.toml` SPA
redirect). `npm run lint` runs ESLint over `src/`.

> Windows note: if PowerShell blocks `npm.ps1`, use `npm.cmd` instead
> (`npm.cmd install`, `npm.cmd run dev`).

## Demo logins

Shown in the collapsible box on the login page. There is **no role picker** —
the role comes from the account:

| Username | Password | Role |
| --- | --- | --- |
| `admin` | `admin123` | Admin |
| `principal` | `principal123` | Principal |
| `teacher1` | `teacher123` | Teacher |
| `RACS-001` | `student123` | Student |

Any teacher login `teacher1`…`teacher12` with `teacher123`, and any student
roll number (e.g. `FITS-042`) with `student123`, also works.

## What's inside

- **Roles & permissions** — admin, principal, teacher, student. The matrix lives
  in `src/constants/permissions.js` (`PERMISSIONS[role]`); `useAuth()` returns
  `{ user, role, login, logout, can }` and `can('student.edit')` gates buttons.
  `RoleRoute` blocks URLs directly (403 page) for Teachers and Requests.
  Read-only roles simply don't see Add/Edit/Delete buttons.
- **Dashboard** — KPI cards, hero donut, calendar, per-trade bars, daily trend
  line, Present/Absent/Leave donut, Top 5 / Bottom 5 trades, watchlist (< 75%),
  and pending holiday requests for the principal. Students see their own month.
- **Students** — search/trade/date/status filters synced to URL params, paginated
  table (25/page), CSV export, admin Add/Edit/Delete, and a detail page with
  month calendar, donut, and day summary.
- **Trades** — the 12 trades (RACS, RACJ, FITS, FITJ, ELSR, ELJR, ETSR, ETJR,
  LFTS, LFTJ, ITES, ITEJ; SR + JR levels, 24 students each = 288) as cards plus
  per-trade detail tables. Admin CRUD on trades.
- **Holidays** — Sundays weekly off, 1st + 3rd Saturday fixed holidays computed,
  plus admin-managed extra holidays. Those direct declarations are
  browser-local only (sessionStorage) and are not shared institute holidays.
- **Requests** — teachers/students raise holiday requests (backend-backed
  `holiday_requests`); only the principal approves/rejects. Admin has no
  holiday-request submission, listing, or decision access. Approvals do not
  create calendar holidays. (The same page's separate student-addition
  workflow is unchanged.)
- **Notifications** — bell badge + dropdown, mark-all-read, persisted per session.
- **Profile** — per-role profile details and a change-password modal (demo).

## Data model (mock)

Deterministic seeded generation: attendance for a student on a date is derived
from `hash(date|roll)` (LCG), so the same day always shows the same records.
Present ≈ in ~08:45–09:15, out ~16:00–16:15; statuses are Present / Absent /
Leave. Sundays, fixed Saturdays, and extra holidays show as Leave ("Holiday").
Future dates are never selectable (date inputs capped at today, next-month
arrows disabled).

Session-scoped persistence (sessionStorage): login session, extra holidays
(browser-local declarations only), notifications, and admin edits to
students/teachers/trades. Holiday requests are backend-persisted, not
session-scoped; legacy sessionStorage requests are ignored.

## Folder structure

```
src/
  app/          providers (Auth, Firebase stub), router, ErrorBoundary
  components/   common/ layout/ charts/
  constants/    roles, trades, statuses, permissions, routes
  contexts/     Holiday, Request, Notification providers
  features/     auth/ admin/ principal/ teacher/ student/ shared/
  services/     mock data + student/teacher/trade/attendance/report/holiday services
  styles/       global.css (design tokens, responsive layout)
  utils/        dateUtils (all date math), seededRandom, csv
public/assets/  logo.png (institute seal, favicon + sidebar + login)
```

## Later: Firebase

Swap each file in `src/services/` for a Firestore implementation behind the same
function signatures, replace `authService.login` with Firebase Auth, and remove
the mock seed in `src/services/mock/mockData.js`. `.env.example` lists the
Firebase config keys that will be needed. `src/app/providers/FirebaseProvider.jsx`
is a placeholder provider that currently passes children through.
