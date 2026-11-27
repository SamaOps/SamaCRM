# Sama CRM — End-to-End Dynamic CRM (Zoho Bigin Clone + Gemini 3.8 Flash)

A dynamic pipeline-first CRM modeled on **Zoho Bigin**, with a modern FastAPI backend, SQLite persistent database (WAL mode), real-time REST API, and native **Google Gemini 3.8 Flash** RAG Copilot integration.

---

## Architecture Overview

```
                      ┌───────────────────────────────────────────────┐
                      │              Browser Client (UI)              │
                      │  - Bigin Kanban Drag-and-Drop (Stages)        │
                      │  - Record Slide-Over (Stage Chevrons)         │
                      │  - Gemini 3.8 Flash Assistant Drawer          │
                      │  - Dynamic Contacts, Deals, Accounts          │
                      └───────────────────────┬───────────────────────┘
                                              │ HTTP / JSON
                                              ▼
                      ┌───────────────────────────────────────────────┐
                      │          FastAPI Server (Port 8080)           │
                      │  - REST API Routers (/api/deals, /contacts)   │
                      │  - Static Asset Server (Serves UI directly)   │
                      └───────────────┬───────────────┬───────────────┘
                                      │               │
                      ┌───────────────▼────────┐  ┌───▼────────────────────────┐
                      │    SQLite Database     │  │  Gemini 3.8 Flash Engine   │
                      │  - WAL Mode, ACID      │  │  - RAG CRM Grounding       │
                      │  - Auto-seeded Records │  │  - Multi-Channel Generator │
                      │  - Foreign Keys        │  │  - Agentic Action Executor │
                      └────────────────────────┘  └────────────────────────────┘
```

---

## Key Features

1. **Bigin Pipeline Core:**
   - Multi-pipeline switcher: *Outreach Pipeline*, *Partnerships Pipeline*, and *Master Pipeline*.
   - Drag-and-drop deal progression with stage confirmation modals for Won (celebration & amount confirmation) and Lost (mandatory Bigin loss reasons).
   - Record Slide-Over with clickable stage progress chevrons, historical touchpoint stream, and team task assignment.
2. **Dynamic Data (No Hardcoding):**
   - Full CRUD for Deals, Contacts, Companies, Tasks, and Users.
   - Dynamic user switcher: instantly switch between team members (Sahil - Admin, Aritra, Ganesh, Priya, David).
   - Duplicate contact detection on email/phone.
3. **Gemini 3.8 Flash AI Copilot:**
   - **RAG CRM Grounding:** Chatbot queries real-time database state to answer questions about at-risk deals, pipeline health, and past customer interactions.
   - **Agentic Actions:** Gemini can automatically execute database updates directly from natural language commands (e.g. *"Schedule a follow-up task for Marcus Chen on Monday"*).
   - **Deal Health Predictor:** Analyzes velocity and past touchpoints to calculate win probability scores and highlight risk factors.
   - **Outreach Generator:** Creates bespoke Email, LinkedIn, and WhatsApp copy tailored to the prospect's industry and previous meeting notes.

---

## Quick Start

### 1. Start the Server
```bash
cd /Users/sama/Desktop/Tracker/CRM
./start.sh
```
Or directly with Python:
```bash
cd /Users/sama/Desktop/Tracker/CRM/backend
python3 run.py
```

### 2. Access the Application
Open your browser at:
👉 **[http://localhost:8080](http://localhost:8080)**

---

## API Reference

- `GET /api/health` — Service health & active Gemini model.
- `GET /api/deals?pipeline_id={id}` — Filter deals by pipeline or owner.
- `POST /api/deals` — Create new deal.
- `PATCH /api/deals/{id}` — Update deal amount, stage, or closing date.
- `GET /api/contacts` — List contacts with search and unreached filter.
- `POST /api/contacts` — Create contact with duplicate email prevention.
- `POST /api/activities/touchpoints` — Log touchpoint with +3-day auto-cadence task.
- `POST /api/ai/chat` — Gemini 3.8 Flash RAG Chatbot with agentic function calling.
- `POST /api/ai/draft-outreach` — Multi-channel customized outreach generator.
- `POST /api/ai/analyze-deal` — Deal health, risk factors, and win probability scoring.
