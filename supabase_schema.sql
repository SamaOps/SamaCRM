-- ========================================================
-- Sama CRM: Supabase PostgreSQL Schema & Clean Seed
-- NGO & Social Impact Outreach Architecture
-- Paste into Supabase Dashboard -> SQL Editor and click 'RUN'
-- ========================================================

-- 1. Create Core Tables
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'Member',
    avatar TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pipelines (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    is_default BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stages (
    id TEXT PRIMARY KEY,
    pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    probability INTEGER DEFAULT 0,
    stage_order INTEGER NOT NULL,
    stage_type TEXT CHECK (stage_type IN ('open', 'won', 'lost')) DEFAULT 'open'
);

CREATE TABLE IF NOT EXISTS companies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    website TEXT,
    industry TEXT,
    size TEXT,
    location TEXT,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    tags JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL DEFAULT '',
    email TEXT,
    phone TEXT,
    whatsapp TEXT,
    linkedin TEXT,
    title TEXT,
    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    source TEXT DEFAULT 'Outreach',
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    status TEXT DEFAULT 'New Lead',
    tags JSONB DEFAULT '[]'::jsonb,
    outreach_touches INTEGER DEFAULT 0,
    last_contacted TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS deals (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    pipeline_id TEXT NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
    stage_id TEXT NOT NULL REFERENCES stages(id) ON DELETE RESTRICT,
    amount NUMERIC DEFAULT 0,
    currency TEXT DEFAULT '₹',
    probability INTEGER DEFAULT 10,
    closing_date TEXT NOT NULL,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    source TEXT DEFAULT 'Outreach',
    donation_type TEXT DEFAULT 'CSR Funds',
    lost_reason TEXT,
    lost_note TEXT,
    tags JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    price NUMERIC NOT NULL DEFAULT 0,
    description TEXT
);

CREATE TABLE IF NOT EXISTS touchpoints (
    id TEXT PRIMARY KEY,
    contact_id TEXT REFERENCES contacts(id) ON DELETE CASCADE,
    deal_id TEXT REFERENCES deals(id) ON DELETE SET NULL,
    channel TEXT NOT NULL,
    direction TEXT NOT NULL,
    outcome TEXT NOT NULL,
    note TEXT,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    occurred_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    due_at TEXT NOT NULL,
    priority TEXT CHECK (priority IN ('High', 'Medium', 'Low')) DEFAULT 'Medium',
    status TEXT CHECK (status IN ('Pending', 'Completed')) DEFAULT 'Pending',
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    related_type TEXT DEFAULT 'deal',
    related_id TEXT,
    reminder_at TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    outcome TEXT NOT NULL,
    duration TEXT NOT NULL,
    notes TEXT,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    related_type TEXT,
    related_id TEXT,
    occurred_at TEXT
);

CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    related_type TEXT NOT NULL,
    related_id TEXT NOT NULL,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    channel TEXT NOT NULL,
    subject TEXT,
    body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    entity TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    diff JSONB,
    user_id TEXT,
    at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tracker_sync_log (
    slot_entry_id INTEGER PRIMARY KEY,
    work_date TEXT NOT NULL,
    user_email TEXT,
    slot_updated_at TEXT,
    extracted_count INTEGER DEFAULT 0,
    sync_status TEXT DEFAULT 'synced',
    raw_summary TEXT,
    synced_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE touchpoints ADD COLUMN IF NOT EXISTS tracker_slot_id INTEGER;

CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    doc_type TEXT DEFAULT 'Proposal / Deck',
    source_type TEXT DEFAULT 'link',
    file_url TEXT,
    file_name TEXT,
    mime_type TEXT,
    file_size INTEGER DEFAULT 0,
    content_b64 TEXT,
    description TEXT,
    related_type TEXT,
    related_id TEXT,
    deal_id TEXT REFERENCES deals(id) ON DELETE SET NULL,
    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS email_accounts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email_address TEXT NOT NULL,
    display_name TEXT,
    provider TEXT DEFAULT 'gmail',
    imap_host TEXT DEFAULT 'imap.gmail.com',
    imap_port INTEGER DEFAULT 993,
    smtp_host TEXT DEFAULT 'smtp.gmail.com',
    smtp_port INTEGER DEFAULT 465,
    app_password TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    last_synced_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS emails (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    message_id TEXT UNIQUE,
    in_reply_to TEXT,
    direction TEXT NOT NULL DEFAULT 'inbound',
    status TEXT DEFAULT 'received',
    from_email TEXT NOT NULL,
    from_name TEXT,
    to_emails TEXT NOT NULL,
    cc_emails TEXT,
    subject TEXT,
    body_text TEXT,
    body_html TEXT,
    snippet TEXT,
    deal_id TEXT REFERENCES deals(id) ON DELETE SET NULL,
    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_read BOOLEAN DEFAULT FALSE,
    has_attachments BOOLEAN DEFAULT FALSE,
    sent_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS email_ignore_rules (
    id TEXT PRIMARY KEY,
    pattern TEXT NOT NULL UNIQUE,
    rule_type TEXT DEFAULT 'sender',
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ========================================================
-- 2. Seed Real Sama Team & Outreach Pipelines (Fresh Start)
-- ========================================================

-- Users (9 Authorized Sama Team Members)
INSERT INTO users (id, name, email, role, avatar) VALUES
    ('u_ganesh', 'Ganesh Pawar', 'ganesh@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
    ('u_brendon', 'Brendon Fernandes', 'brendon@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
    ('u_aritra', 'Aritro', 'aritra@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=100&h=100&fit=crop&crop=faces'),
    ('u_manisha', 'Manisha', 'manisha@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=100&h=100&fit=crop&crop=faces'),
    ('u_sahil', 'Sahil', 'sahil@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=100&h=100&fit=crop&crop=faces'),
    ('u_chelsy', 'Chelsy', 'chelsy@thesama.in', 'Member', 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=100&h=100&fit=crop&crop=faces'),
    ('u_soumili', 'Soumili', 'soumili@thesama.in', 'Member', 'https://images.unsplash.com/photo-1529626455594-4ff0802cfb7e?w=100&h=100&fit=crop&crop=faces'),
    ('u_shweta', 'Shweta', 'shweta@thesama.in', 'Member', 'https://images.unsplash.com/photo-1548142813-c348350df52b?w=100&h=100&fit=crop&crop=faces'),
    ('u_bhavik', 'Bhavik', 'bhavik@thesama.in', 'Member', 'https://images.unsplash.com/photo-1539571696357-5a69c17a67c6?w=100&h=100&fit=crop&crop=faces')
ON CONFLICT (id) DO NOTHING;

-- Pipelines
INSERT INTO pipelines (id, name, description, is_default) VALUES
    ('corporate', 'Corporate Outreach', 'CSR partnerships, corporate sponsorship, laptop/hardware drives & employee volunteering', TRUE),
    ('ngo', 'NGO Implementation Partners', 'Grassroots co-delivery partners, community orgs & MoU alliances', FALSE),
    ('grants', 'Grants / Fundraising / Fellowship Tracker', 'Philanthropic foundations, institutional grant cycles & fellowship awards', FALSE)
ON CONFLICT (id) DO NOTHING;

-- Lifecycle Stages (NGO Focused with 2-Step Donation Milestones)
INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type) VALUES
    ('corp_s1', 'corporate', 'Identified / Prospecting', '#64748b', 10, 1, 'open'),
    ('corp_s2', 'corporate', 'Initial Outreach / Pitch Sent', '#0ea5e9', 25, 2, 'open'),
    ('corp_s3', 'corporate', 'Follow-up & Alignment Call', '#8b5cf6', 45, 3, 'open'),
    ('corp_s4', 'corporate', 'CSR Proposal / MoU Submitted', '#f59e0b', 75, 4, 'open'),
    ('corp_s5', 'corporate', 'First Donation / Grant Received', '#10b981', 100, 5, 'won'),
    ('corp_s6', 'corporate', 'Multiple / Recurring Contributions Received', '#059669', 100, 6, 'won'),
    ('corp_s7', 'corporate', 'Outreach Paused / Not Aligned', '#ef4444', 0, 7, 'lost'),
    ('ngo_s1', 'ngo', 'Referral / Identified', '#64748b', 10, 1, 'open'),
    ('ngo_s2', 'ngo', 'Initial Connect & Capability Review', '#0ea5e9', 25, 2, 'open'),
    ('ngo_s3', 'ngo', 'Synergy Call & Field Due Diligence', '#8b5cf6', 50, 3, 'open'),
    ('ngo_s4', 'ngo', 'MoU & Alliance Drafted', '#f59e0b', 75, 4, 'open'),
    ('ngo_s5', 'ngo', 'Active Implementation Partner Onboarded', '#10b981', 100, 5, 'won'),
    ('ngo_s6', 'ngo', 'Multi-Region Program Expansion', '#059669', 100, 6, 'won'),
    ('ngo_s7', 'ngo', 'Partnership Paused', '#ef4444', 0, 7, 'lost'),
    ('grant_s1', 'grants', 'Opportunity Identified / RFP Sourced', '#64748b', 10, 1, 'open'),
    ('grant_s2', 'grants', 'Concept Note / LOI Submitted', '#0ea5e9', 25, 2, 'open'),
    ('grant_s3', 'grants', 'Shortlisted & Under Review', '#8b5cf6', 50, 3, 'open'),
    ('grant_s4', 'grants', 'Full Application / Due Diligence', '#f59e0b', 75, 4, 'open'),
    ('grant_s5', 'grants', 'First Grant Disbursed / Awarded', '#10b981', 100, 5, 'won'),
    ('grant_s6', 'grants', 'Multi-Year Grant / Renewal Partner', '#059669', 100, 6, 'won'),
    ('grant_s7', 'grants', 'Application Declined / Not Selected', '#ef4444', 0, 7, 'lost')
ON CONFLICT (id) DO NOTHING;

-- Fresh Start: Products / programs are created by the team as needed (0 dummy records)
