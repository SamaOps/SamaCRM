# Sama CRM

Partnership CRM for Sama, modelled on Zoho Bigin and written in NGO language: partners are
**onboarded**, contributions are **received**, and nothing is ever a "deal won".

Stack: FastAPI · Postgres on Supabase (SQLite for local development) · plain JavaScript UI.

## Pipelines and stages

| Corporate Outreach | NGO Implementation Partners | Grants / Fundraising / Fellowships |
|---|---|---|
| Identified | Identified / referred | Opportunity found |
| Reached out | Intro call | Eligibility check |
| In conversation | Capability review & due diligence | Concept note / LOI sent |
| Meeting held | MoU in progress | Full application submitted |
| Proposal shared | **Partner onboarded** | Under review / shortlisted |
| Commitment confirmed | Active implementation | Awarded (funds pending) |
| **First contribution received** | Expanded / renewed | **First tranche received** |
| **Repeat partner** | *Paused / not a fit* | **Multiple tranches / renewed** |
| *Not now / revisit later* · *Declined* | | *Not applying* · *Not selected* |

- **Temperature** (Hot / Warm / Waiting on them / Gone quiet) is a separate field, not a stage.
- **Contribution types** are multi-select: laptops & devices, CSR funds, employee volunteering,
  programme sponsorship, grant, research / MoU, pro bono, e-waste, apprenticeships. The board filter
  answers "laptops only / funds only / laptops + funds".
- **Contributions ledger**: every donation received is a row (devices, ₹, volunteer hours, date,
  acknowledgement / 80G receipt). Recording the first one moves the record to *First contribution
  received*; a second moves it to *Repeat partner*. A thank-you task is created automatically.
- Stage definitions live in one place: `backend/app/constants.py`.

## Nothing hardcoded: Settings (admins)

Everything that used to be in code lives in the database and is edited in **Settings**:

- **Pipelines & stages**: create, rename, recolour or delete pipelines (when empty); add/edit stages with type
  (active / onboarded / not now / closed), their column on the "All pipelines" board, and which stage receives a
  first or repeat contribution.
- **Dropdown lists**: contribution types (colour, short label, unit, counts-as-funds, words that identify it in
  the sheet), temperatures, priorities, decline / not-now reasons, organisation types, tracks (→ pipeline),
  outreach channels, board columns. Renaming a value updates every record that uses it; hiding keeps history.
- **Programmes**: Sama Saathi, DigiKendra, Renew Desk… with usage counts.
- **Team**: add members, set Admin/Member, turn access off, and the names used for them in the sheets
  (e.g. "Aritro") so imports assign owners correctly.
- **Sheet import & defaults**: default pipeline, follow-up and "gone quiet" days, Google Sheet id and tab ids,
  the text patterns the importer uses, and a **data check** showing how many sheet cells are stored in the CRM.

First-run values come from `backend/app/constants.py` (migration 002 copies them into the database once).

## Same as the sheets

- **Sheet view** shows live CRM data with the exact columns of *Sama Accounts: Consolidated View*
  (Summary · Existing partners · Prospects · Meetings & calls) and *Outreach Tracker* (one tab per owner).
  Rows open the record; **Download .xlsx** regenerates the workbook from current data.
- Every imported row is kept verbatim (`sheet_rows`) and shown on the record under "Show the original sheet rows".

## Importing the outreach sheets

Admins: avatar menu → **Import outreach sheet**.

1. **Upload .xlsx** (recommended): the consolidated view (Summary, Existing partners, Prospects,
   Meetings & calls) and optionally *Outreach Tracker - Active Conversations* (per-owner tabs with
   emails, phones and P0–P2 priority).
2. **From Google Sheets**: only while the sheet is shared "anyone with the link".

Command line: `cd backend && python3 import_sheets.py consolidated.xlsx tracker.xlsx`.

What the import creates: organisations, one contact per person, partnership records with the stage
mapped from the sheet plus evidence (meeting held, proposal sent), temperature, priority,
contribution types, programmes, next step + task, the dated timeline (follow-ups, tracker notes,
team-chat updates), meetings, upcoming meetings as tasks, contributions where the sheet records a
handover count, and the Summary tab's "decisions needed from leadership".

It is safe to re-run. Records are matched by organisation; anything the team edited in the CRM
after the last import keeps its changes (the sheet only fills blanks and adds new timeline entries).

## Security

- Sign-in is Google only. The token's audience is verified and new accounts are limited to
  `ALLOWED_EMAIL_DOMAINS`. Every API call needs a signed session (`Authorization: Bearer …`);
  the server sets the acting user itself, so it cannot be spoofed from the browser.
- Members see and edit only their own records; admins manage stages, users and imports.
- Mailbox app passwords are encrypted at rest.
- Password-less email login exists for local development only (`ALLOW_DEV_LOGIN=1`).

Required in production: `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, `DATABASE_URL`. See `backend/.env.example`.

## Database

Schema changes are versioned migrations in `backend/app/migrations.py`; they run automatically on
start (SQLite and Postgres) and are recorded in `schema_migrations`. The `deals` table name is kept
for compatibility; it stores partnership / application records.

## Speed

- **One request for the first screen.** After sign-in the app calls `GET /api/bootstrap`, which reads
  partnerships, contacts, organisations, tasks, emails and the Home overview in parallel on pooled
  database connections (before: about 12 separate calls, each opening a new database connection).
- **Pooled, low-round-trip database access.** Connections are reused (`DB_POOL_MAX`). Reads run without
  BEGIN/COMMIT, and writes still run in one transaction per request. Lists and settings are cached in
  memory for 30 s and refreshed as soon as an admin changes them.
- **Fast first paint.** Tailwind is prebuilt (`frontend/css/tailwind.css`, ~8 KB gzipped) instead of
  being compiled in the browser on every load. Assets carry a content hash (`?v=`) and are cached for a year.
  Responses are gzipped.
- **Instant repeat visits.** The last loaded data is kept in this browser (cleared on sign-out or when
  another person signs in), drawn at once, then refreshed. Only the screen on display is drawn.
  Switching pipeline or owner filters happens in the browser with no server call.
- **Sign-in.** The Google button appears as soon as Google's script loads (a placeholder holds its place).
  One Tap is offered, and errors (wrong domain, blocked script) show in the card with a retry.
  Google ID tokens are verified locally against Google's cached keys.

After changing classes in `index.html` or `js/*.js`, rebuild the CSS and asset versions:

```
./frontend/build/build.sh
```

## Run locally

```bash
pip install -r requirements.txt
cd backend
cp .env.example .env      # fill in values; ALLOW_DEV_LOGIN=1 is fine locally
python3 run.py            # http://localhost:8080
```

## API (selection)

- `GET /api/deals?pipeline_id=` — records with stage, temperature, priority, contribution totals
- `PATCH /api/deals/{id}` — stage, temperature, priority, contribution_types, next_step, leadership ask…
- `GET|POST|PATCH|DELETE /api/contributions` — contributions ledger; `GET /api/contributions/impact`
- `GET /api/reports/home` — My day: meetings, leadership asks, gone quiet, pipeline at a glance
- `POST /api/integrations/sheet-import`, `POST /api/integrations/sheet-import/upload` — admin import
- `GET /api/integrations/sheet-import/coverage` — data check (sheet cells stored in CRM fields)
- `GET /api/exports/{consolidated|tracker}/rows|download` — sheet layouts from live data / .xlsx
- `/api/settings/*`, `POST|PATCH|DELETE /api/pipelines` — lists, app settings, team, programmes, pipelines
- `PATCH /api/contacts/{id}`, `PATCH /api/companies/{id}`, `PATCH /api/activities/tasks/{id}` — edits
