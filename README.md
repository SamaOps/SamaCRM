# Sama CRM

Partnership CRM for Sama, written in NGO language: partners are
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
  acknowledgement / 80G receipt). Recording one moves the record forward (see below) and creates a
  thank-you / receipt task.
- The stages above are the first-run defaults. After that, pipelines and stages are edited in
  **Settings → Pipelines** (seed values: `backend/app/constants.py`).

## How a record moves, end to end

Every partnership, NGO partner or grant application is one record. It sits in exactly one stage of
one pipeline. Each stage has a **type**, which decides what the stage means everywhere in the CRM:

| Stage type | Meaning | Examples |
|---|---|---|
| Active (`open`) | Still being worked on | Identified … Commitment confirmed, Intro call, MoU in progress |
| Onboarded (`won`) | A partner: contributing, onboarded or funded | First contribution received, Repeat partner, Partner onboarded, First tranche received |
| Not now (`parked`) | Paused; may come back | Not now / revisit later, Not applying / withdrawn |
| Closed (`lost`) | Ended | Declined, Paused / not a fit, Not selected |

Each stage also has a column on the "All pipelines" board (Identified → Reached out → In conversation →
Proposal / MoU / Application → First contribution / Onboarded → Repeat / Renewed → Closed / Not now).

### 1. A record is created

- **By hand:** *New Partnership* (choose pipeline, stage, owner, contribution types).
- **From the sheets:** *Import outreach sheet*. The stage comes from the sheet's own Stage column and
  evidence in the row (a meeting held → *Meeting held*, a proposal sent → *Proposal shared*, a handover
  count → a contribution). Re-running the import never overwrites what the team changed in the CRM.

### 2. Moving it by hand

Drag the card on the **Pipelines** board, or change the stage on the record:

| Moving to… | What happens |
|---|---|
| An Active stage | Moves at once |
| *First contribution received* / *Repeat partner* (or *First tranche* / *Multiple tranches*) | Opens **Record contribution**. In the CRM these stages are reached by recording what was received. (Partners imported as "Existing partner" from the sheet keep that stage even where the sheet recorded no quantity; record their contributions when known.) |
| Another Onboarded stage (e.g. NGO *Partner onboarded*, *Active implementation*) | Asks for the onboarding date, then moves |
| *Declined* / *Not now* | Asks for a reason (from Settings → Lists) and an optional note, then moves |

### 3. Moving automatically

Three things move a record on their own. Which stage each one moves to is set per stage in
**Settings → Pipelines → "Moves here automatically when"**, so nothing depends on stage names:

| Event | Moves to | Rules |
|---|---|---|
| A meeting is logged as **Held** (*+ Log call / meeting* → Meeting, today or an earlier date) | The pipeline's *meeting held* stage. Defaults: Corporate → **Meeting held**, NGO → **Intro call**; Grants has none until you mark one | Only from an Active stage, and only forward: a record already past that stage (e.g. *Proposal shared*) stays where it is. Planned (future-dated) or Cancelled meetings don't move anything |
| The **first contribution** is recorded | **First contribution received** (Grants: **First tranche received**) | Also creates a "Send thank-you + acknowledgement / receipt" task and adds the contribution to the timeline |
| A **second or later contribution** is recorded | **Repeat partner** (Grants: **Multiple tranches / renewed**) | Same as above |

Automatic moves only go forward. Deleting a contribution or a meeting does not move a record back;
drag it back by hand if needed. Every move (by hand or automatic) is written to the record's history.

Records created by integrations follow the same rules: the SamaTracker sync and the AI conversation
ingest pick the pipeline from Settings (by id or name; unknown → the default pipeline), place new
records only in an **active** stage, advance existing ones only forward and only while active, take
contribution types, channels and programmes from Settings → Lists, and never create a second record for
the same organisation in the same pipeline.

**Deleting** a record also deletes its own history (timeline entries, meetings, tasks, contributions and
its original sheet rows); the organisation and its contacts stay. Pipelines and stages can only be
deleted when no record uses them.

### 4. What else updates when you log activity

*+ Log call / meeting* on a record saves the log against that record (the dialog shows "For: …"):

- **Email / LinkedIn / WhatsApp / Call:** added to the timeline; *Last activity* is set to its date;
  a reply received wakes a *Gone quiet* record up to *Warm*.
- **Meeting, Held:** as above, plus the automatic stage move. *Sama side* / *Their side* are stored.
- **Meeting, Planned (future date):** fills *Upcoming meeting / deadline* and shows on Home under
  upcoming meetings; no stage move.
- A follow-up task is created (in 3 days, or the day after a planned meeting) unless unticked.
- *Gone quiet*: Home lists Active records whose temperature is *Gone quiet* or whose last activity is
  older than the "gone quiet" days in Settings.

### 5. How it shows in Sheet view and the .xlsx

Sheet view and *Download .xlsx* are rebuilt from the database each time they are opened, in the same
columns as the outreach workbooks. Nothing is copied or cached, so every change above shows the next
time Sheet view is opened (click **Sheet view** in the left menu to reload while it is open).

**Consolidated view**

| Tab | Which records |
|---|---|
| Summary | Count of records per sheet stage, plus "decisions needed from leadership" |
| Existing partners | Records in an Onboarded stage on the *First contribution / Onboarded* or *Repeat / Renewed* board column |
| Prospects | All other records (active, not now, declined) |
| Meetings & calls | Every meeting on a record, imported or logged in the CRM (Source shows "Logged in CRM") |

The **Stage** column follows the outreach sheet's convention, not the pipeline stage name:

| Pipeline stage | Stage column |
|---|---|
| Any Active stage | The temperature (Hot / Warm / Waiting on them / Gone quiet); the stage name if none is set |
| Onboarded (partner) stages | Existing partner |
| Closed | Declined |
| Not now | Parked |

The pipeline stage itself is visible on the board and on the record. Reaching a partner stage clears
the temperature, which only applies to records still being worked on.

Other columns that change with activity: *Meetings & calls held* (the sheet's text plus meetings/calls
logged in the CRM), *Upcoming meeting / deadline*, *Last activity*, *Days since last activity*,
*Full conversation timeline*. Two structured columns follow the sheet's own: *Contribution type* and
*Outreach channel*.

**Owner tracker:** one tab per owner; changing the owner moves the row to that owner's tab. Closed
records appear here only if they have a Track set (as in the original tracker).

**Download .xlsx** produces the same tabs and columns as the screen.

### 6. Reports and Home

- **Home:** stage funnel by board column, partners (first + repeat), devices received, tasks, upcoming
  meetings, leadership asks, gone-quiet list, workload by owner.
- **Reports** (`GET /api/reports/analytics`): filter by **period** (last 7/30/90 days, this/last month,
  this quarter, this/last financial year Apr–Mar, all time or a custom range), **pipeline** and **owner**
  (Members always see only their own records). The choice is remembered in the browser. Panels:
  - *Cards* with the change against the previous period of the same length: new prospects,
    conversations, meetings held, partners onboarded, contributions received, active pipeline (today).
  - *Activity over time* (per day, week or month depending on the range).
  - *Pipeline health* (today): active records by days since the last conversation, gone quiet,
    overdue next steps and tasks, records waiting on leadership.
  - *Conversion funnel*: records first contacted in the period, by the furthest board column reached.
  - *Team performance*, *Contribution mix*, *Conversations by channel*, *How new prospects were reached*,
    *Why records close*, *Time to first contribution*, *Most active this period*.
  - *All records*: search, filter by status, sort, and **Download CSV** of what is shown.

  Definitions used everywhere on the page:
  - **Started** = first contact date (sheet or CRM), else the first logged activity, else the day the
    record was created in the CRM. A record imported with no date at all is left undated.
  - **Conversation** = a logged email, call, LinkedIn / WhatsApp message or first outreach; internal notes,
    tracker / team updates and contribution entries are not counted. Meetings are counted separately.
  - **Meeting held** = a meeting dated in the period, not marked Planned / Cancelled / Upcoming / Deadline.
  - **Partner onboarded** = the date of the first recorded contribution, or the onboarding date entered
    when a record was moved to an onboarded stage. Partners imported from the sheet without a
    contribution count in "partners in total" but have no onboarding date until one is recorded.

### 7. Test it end to end

Use a record named **TEST …** and delete it (and its organisation) afterwards. Filter Sheet view with
the full name, because the filter searches every column.

1. **Create** "TEST Org" in Corporate Outreach at *In conversation* → Sheet view → Consolidated →
   **Prospects** shows it (Stage = its temperature) and Owner tracker shows it under your name.
2. **Edit** channel, next step, location → the matching columns change in both layouts.
3. **Log a held meeting** → stage becomes *Meeting held* (board), a row appears in **Meetings & calls**,
   *Meetings & calls held* and *Last activity* update.
4. **Log a planned meeting** (next week) → *Upcoming meeting / deadline* and Home show it; stage unchanged.
5. **Record a contribution** (Laptops & devices, 10) → stage *First contribution received*; the row moves
   from Prospects to **Existing partners** (Stage = "Existing partner"); a thank-you task appears;
   Reports → Contribution mix shows the devices.
6. **Record a second contribution** → *Repeat partner*; stays in Existing partners.
7. **Drag back** to *In conversation* → back in Prospects.
8. **Decline** it (drag to *Declined*, choose a reason) → Prospects with Stage "Declined".
9. **Download .xlsx** after any step → the file matches the screen.
10. **Delete** the record and the "TEST Org" organisation → gone everywhere.

Automated versions of these checks are run against SQLite and Postgres during development
(API, sheet-layout and browser tests).

## Using a partnership page (for the team)

Open any card on the pipeline. The page has five tabs:

| Tab | What it is for |
|---|---|
| **Overview** | The **Next step** box first (what, by when; red when overdue), then stage, temperature, priority and owner, what they contribute, open tasks and the latest 3 activities. Rarely used fields sit under *More details* and *Needs leadership input*. |
| **Activity** | Everything said and done: calls, meetings, emails, sheet updates and **team comments** (internal only). Filter buttons narrow it to calls & meetings, emails, outreach or updates. |
| **Emails** | Email threads with this partner, and *Compose email*. |
| **Contributions & files** | What they actually gave (laptops, funds, volunteer hours) and files or links such as proposals, MoUs and 80G receipts. |
| **History** | Who changed what, and when. |

Buttons at the top: **+ Log activity** after every call, meeting or email; *Send email*; *Record contribution* when something arrives; *More* for adding a file or opening the organisation.

Words used everywhere: **Organisation** (the company or NGO), **Partnership** (one organisation in one pipeline), **Activity** (any call, email, meeting or update), **Contribution** (what they actually gave), **Owner** (the person responsible).

## Nothing hardcoded: Settings (admins)

Everything that used to be in code lives in the database and is edited in **Settings**:

- **Pipelines & stages**: create, rename, recolour or delete pipelines (when empty); add/edit stages with type
  (active / onboarded / not now / closed), their column on the "All pipelines" board, and whether records move
  there automatically (a meeting logged as Held, the first contribution, or a repeat contribution).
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

It is safe to re-run. Records are matched by organisation (including records from the old sheet
sync, which are reused rather than duplicated); anything the team edited in the CRM after the last
import keeps its changes (the sheet only fills blanks and adds new timeline entries). Two things
refresh on every record either way:

- **Dates are facts**: the latest touch (sheet, tracker or CRM, whichever is newest) and the
  earliest first outreach win.
- **The sheet's own copies** ("Stage in sheet", "Meetings & calls held", "Contacts as written",
  the timeline text) always show what the sheet says now.

Meetings the sheet lists **without a date** stay on their records, shown as "Date not recorded",
and are left out of date-based Reports (the Meetings held card notes how many). Re-run the import
once after deploying migration 007 so existing undated meetings get marked.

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

**Protections (migration 005, Postgres / Supabase).** Nothing is deleted or rewritten by it.
- **Row-level security** on every table, with one policy (`sama_crm_server_only`) that refuses only
  Supabase's public API roles (`anon`, `authenticated`). The CRM's server connection keeps full access;
  the public "anon" key can no longer read or change CRM data through Supabase's REST API.
- **Rules the database enforces:** every date column holds a real date (`YYYY-MM-DD`, optionally with a
  time); activity always has a date; contribution quantity / amount / hours are never negative; titles,
  organisation names and list values are never blank; roles are Admin or Member; original sheet rows
  belong to their record (deleted with it).
- **One organisation per name** (case and surrounding spaces ignored). Every place that creates an
  organisation (forms, import, email capture, integrations) reuses an existing one with the same name;
  creating or renaming to a taken name gives a clear message.
- **Indexes** on every column used to join or filter.
- **Legacy tables/columns** (`calls`, `notes`, `templates`, `deals.amount`, `deals.tags`…) are kept and
  labelled in the database as not used; nothing is dropped.
- If existing rows break a rule, the rule still applies to new data and the health check lists the rows
  to fix; after fixing them, the next start-up completes the rule. If the database user in `DATABASE_URL`
  does not own the tables, start the backend once with the owner's connection (Supabase: `postgres`).

**One contact per email** (case and spaces ignored; blank emails allowed). Every place that adds people
(forms, sheet import, email capture, SamaTracker sync) reuses the contact that already has the address,
and adding or editing a contact to a taken address gives a clear message. Existing duplicates are
resolved by an admin in **Contacts → Review duplicates** (the banner appears when there are any):
- **Merge** (same person): pick who to keep; their partnership records, calls / meetings / notes,
  tasks, emails and documents from the other copies move onto that contact, blank fields (phone, title,
  organisation…) are filled from them, notes are combined, then the copies are removed. Nothing is lost.
- **Different people** (e.g. a shared `csr@` inbox): the address stays on the chosen contact; the others
  keep it in their notes.
- *Merge all with the same name* handles the obvious cases at once; groups with different names are
  always left for a person to decide. Every action is in the audit log.
The database rule (`uq_contacts_email`) is added automatically at the next start-up once no duplicates remain.

**Deleting:** a record takes its own history with it (timeline, meetings, tasks, contributions, sheet
rows); deleting a contact keeps calls / meetings on their partnership records (the person is unlinked).
Every change to records, contacts, organisations, contributions, stages, lists and the team is in the
audit log.

**Health check (read-only):** `cd backend && python3 db_health_check.py` reports row counts, sheet coverage,
integrity, duplicates, date formats, values outside the Settings lists, completeness, row-level
security and whether every rule is fully in place. It opens the database read-only.

**Accuracy check against the sheets (read-only):**
`cd backend && python3 data_accuracy_check.py "<consolidated view .xlsx>" "<owner tracker .xlsx>"` compares every row
of both sheets with the CRM field by field (organisations, records, owners, stages / temperature, contacts, emails,
phones, dates, status, next steps, channels, priorities, meetings, leadership asks) and lists every difference.
Values the team has changed in the CRM since the import are counted separately from real gaps; it also lists
where the two sheets disagree with each other and meetings that have no date in the sheet.

**Backups:** turn on daily backups / point-in-time recovery in the Supabase project
(Project settings → Database → Backups). This cannot be set from the app.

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
- `POST /api/activities/touchpoints` — log email / call / meeting (`deal_id`, `occurred_at`, `sama_side`, `their_side`); returns `stage_moved`
- `GET /api/bootstrap` — everything the first screen needs, in one call
- `GET /api/reports/analytics?date_from=&date_to=&pipeline_id=&owner_id=` — Reports page data
- `GET /api/reports/home` — My day: meetings, leadership asks, gone quiet, pipeline at a glance
- `POST /api/integrations/sheet-import`, `POST /api/integrations/sheet-import/upload` — admin import
- `GET /api/integrations/sheet-import/coverage` — data check (sheet cells stored in CRM fields)
- `GET /api/exports/{consolidated|tracker}/rows|download` — sheet layouts from live data / .xlsx
- `/api/settings/*`, `POST|PATCH|DELETE /api/pipelines` — lists, app settings, team, programmes, pipelines
- `PATCH /api/contacts/{id}`, `PATCH /api/companies/{id}`, `PATCH /api/activities/tasks/{id}` — edits
