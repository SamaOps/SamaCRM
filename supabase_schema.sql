-- ========================================================
-- Sama CRM: Supabase PostgreSQL Schema & Initial Seed
-- Paste this script into your Supabase Dashboard -> SQL Editor and click 'RUN'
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
    source TEXT DEFAULT 'Inbound',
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
    currency TEXT DEFAULT '$',
    probability INTEGER DEFAULT 10,
    closing_date TEXT NOT NULL,
    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    source TEXT DEFAULT 'Inbound',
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

-- ========================================================
-- 2. Seed Initial Admin Users & Outreach Baseline Data
-- ========================================================

-- Users (Admins & Sample Member)
INSERT INTO users (id, name, email, role, avatar) VALUES
    ('u_admin', 'Ganesh Pawar', 'ganesh@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
    ('u_aritra', 'Aritra', 'aritra@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
    ('u_member', 'Ganesh Pawar (Member)', 'ganeshpppawar864@gmail.com', 'Member', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces')
ON CONFLICT (id) DO NOTHING;

-- Pipelines
INSERT INTO pipelines (id, name, description, is_default) VALUES
    ('corporate', 'Corporate Outreach', 'CSR partnerships, corporate sponsorship & employee volunteering', TRUE),
    ('ngo', 'NGO Implementation Partners', 'Grassroots co-delivery partners, community orgs & MoU alliances', FALSE),
    ('grants', 'Grants / Fundraising / Fellowship Tracker', 'Philanthropic foundations, institutional grant cycles & fellowship awards', FALSE)
ON CONFLICT (id) DO NOTHING;

-- Stages
INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type) VALUES
    ('corp_s1', 'corporate', 'Identified / Prospecting', '#64748b', 10, 1, 'open'),
    ('corp_s2', 'corporate', 'Initial Pitch Sent', '#0ea5e9', 25, 2, 'open'),
    ('corp_s3', 'corporate', 'Follow-up / Cadence', '#8b5cf6', 40, 3, 'open'),
    ('corp_s4', 'corporate', 'Alignment Meeting', '#f59e0b', 65, 4, 'open'),
    ('corp_s5', 'corporate', 'CSR Proposal Submitted', '#ec4899', 85, 5, 'open'),
    ('corp_s6', 'corporate', 'Corporate Partner Secured', '#10b981', 100, 6, 'won'),
    ('corp_s7', 'corporate', 'Not Aligned / Dropped', '#ef4444', 0, 7, 'lost'),
    ('ngo_s1', 'ngo', 'Referral / Identified', '#64748b', 10, 1, 'open'),
    ('ngo_s2', 'ngo', 'Initial Outreach', '#0ea5e9', 25, 2, 'open'),
    ('ngo_s3', 'ngo', 'Synergy & Capability Call', '#8b5cf6', 50, 3, 'open'),
    ('ngo_s4', 'ngo', 'Due Diligence / Field Review', '#f59e0b', 75, 4, 'open'),
    ('ngo_s5', 'ngo', 'MoU & Agreement Drafted', '#ec4899', 90, 5, 'open'),
    ('ngo_s6', 'ngo', 'Active Implementation Partner', '#10b981', 100, 6, 'won'),
    ('ngo_s7', 'ngo', 'Partnership Paused', '#ef4444', 0, 7, 'lost'),
    ('grant_s1', 'grants', 'Opportunity Identified', '#64748b', 10, 1, 'open'),
    ('grant_s2', 'grants', 'Concept Note / LOI Submitted', '#0ea5e9', 25, 2, 'open'),
    ('grant_s3', 'grants', 'Shortlisted / Under Review', '#8b5cf6', 50, 3, 'open'),
    ('grant_s4', 'grants', 'Full Application Submitted', '#f59e0b', 75, 4, 'open'),
    ('grant_s5', 'grants', 'Interview / Due Diligence', '#ec4899', 90, 5, 'open'),
    ('grant_s6', 'grants', 'Grant Awarded / Fellowship Won', '#10b981', 100, 6, 'won'),
    ('grant_s7', 'grants', 'Application Declined', '#ef4444', 0, 7, 'lost')
ON CONFLICT (id) DO NOTHING;

-- Partner Organizations
INSERT INTO companies (id, name, website, industry, size, location, owner_id, tags) VALUES
    ('c1', 'TCS Foundation CSR', 'https://tcs.com/csr', 'Corporate CSR', '1000+', 'Mumbai, MH', 'u_admin', '["Corporate-Partner", "CSR-Grant"]'::jsonb),
    ('c2', 'Gramin Seva Community Alliance', 'https://graminseva.org', 'Grassroots NGO', '50-100', 'Pune, MH', 'u_member', '["Implementation-Partner", "Grassroots"]'::jsonb),
    ('c3', 'Azim Premji Philanthropic Initiatives', 'https://azimpremjifoundation.org', 'Philanthropic Foundation', '500+', 'Bengaluru, KA', 'u_admin', '["Grant-Donor", "Institutional"]'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- Contacts
INSERT INTO contacts (id, first_name, last_name, email, phone, whatsapp, linkedin, title, company_id, source, owner_id, status, tags, outreach_touches, last_contacted) VALUES
    ('ct1', 'Aditi', 'Sharma', 'aditi.sharma@tcs.com', '+91-98201-11223', '+919820111223', 'https://linkedin.com/in/aditi-sharma-csr', 'Head of Corporate Social Responsibility', 'c1', 'LinkedIn Outreach', 'u_admin', 'Meeting Scheduled', '["CSR Champion", "Corporate Partner"]'::jsonb, 2, '2026-11-28'),
    ('ct2', 'Rohan', 'Deshmukh', 'rohan@graminseva.org', '+91-98230-44556', '+919823044556', 'https://linkedin.com/in/rohan-deshmukh-ngo', 'Executive Director', 'c2', 'Community Referral', 'u_member', 'In Discussion', '["Field Delivery Lead", "Grassroots"]'::jsonb, 1, '2026-11-28'),
    ('ct3', 'Dr. Sunita', 'Sen', 'sunita.sen@azimpremjifoundation.org', '+91-98450-77889', '+919845077889', 'https://linkedin.com/in/sunita-sen-phd', 'Senior Grants & Fellowship Officer', 'c3', 'RFP / Open Grant Call', 'u_admin', 'Under Review', '["Grant Officer", "Fellowship"]'::jsonb, 1, '2026-11-27')
ON CONFLICT (id) DO NOTHING;

-- Deals (Outreach Initiatives)
INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, currency, probability, closing_date, owner_id, source, lost_reason, lost_note, tags) VALUES
    ('d1', 'TCS CSR - Digital Literacy & Youth Skilling Sprint', 'ct1', 'c1', 'corporate', 'corp_s4', 0, '', 65, '2026-12-10', 'u_admin', 'LinkedIn Outreach', NULL, NULL, '["Youth Skills & Digital Literacy", "Corporate CSR"]'::jsonb),
    ('d2', 'Gramin Seva - Community Health On-Ground Implementation MoU', 'ct2', 'c2', 'ngo', 'ngo_s3', 0, '', 50, '2026-12-12', 'u_member', 'Community Referral', NULL, NULL, '["Health Equity & Community Care", "Implementation Partner"]'::jsonb),
    ('d3', 'APPI 2027 Fellowship & Grassroots Grant Application', 'ct3', 'c3', 'grants', 'grant_s2', 0, '', 25, '2026-12-20', 'u_admin', 'RFP Grant Cycle', NULL, NULL, '["Grant & Foundation Alignment", "Fellowship Tracker"]'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- Products (Outreach Service Programs)
INSERT INTO products (id, name, price, description) VALUES
    ('prd1', 'Community Health Delivery Pod', 0, 'On-ground healthcare alliance mobilization'),
    ('prd2', 'Digital Literacy & Skilling Program', 0, 'Corporate CSR youth training framework'),
    ('prd3', 'Grassroots Fellowship Cadence', 0, 'Annual fellowship cohort & grant application tracker')
ON CONFLICT (id) DO NOTHING;

-- Tasks
INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id, reminder_at) VALUES
    ('tsk1', 'Send CSR alignment deck and program KPIs to Aditi Sharma', '2026-11-29', 'High', 'Pending', 'u_admin', 'deal', 'd1', '2026-11-29 15:00'),
    ('tsk2', 'Draft preliminary MoU scope for Gramin Seva field deployment', '2026-11-30', 'Medium', 'Pending', 'u_member', 'deal', 'd2', '2026-11-30 11:00')
ON CONFLICT (id) DO NOTHING;
