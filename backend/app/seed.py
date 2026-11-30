import json

def populate_seed_data(conn):
    # 1. Users - Configured with requested Admin & Member accounts
    users = [
        ('u_admin', 'Ganesh Pawar', 'ganesh@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
        ('u_aritra', 'Aritra', 'aritra@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
        ('u_member', 'Ganesh Pawar (Member)', 'ganeshpppawar864@gmail.com', 'Member', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
    ]
    conn.executemany("INSERT INTO users (id, name, email, role, avatar) VALUES (?, ?, ?, ?, ?)", users)

    # 2. Three Pipelines as requested by Sama Outreach Leadership:
    # (1) Corporate Outreach (2) NGO Implementation Partners (3) Grants/Fundraising/Fellowship Tracker
    pipelines = [
        ('corporate', 'Corporate Outreach', 'CSR partnerships, corporate sponsorship & employee volunteering', 1),
        ('ngo', 'NGO Implementation Partners', 'Grassroots co-delivery partners, community orgs & MoU alliances', 0),
        ('grants', 'Grants / Fundraising / Fellowship Tracker', 'Philanthropic foundations, institutional grant cycles & fellowship awards', 0),
    ]
    conn.executemany("INSERT INTO pipelines (id, name, description, is_default) VALUES (?, ?, ?, ?)", pipelines)

    # 3. Pipeline Specific Lifecycle Stages
    stages = [
        # (1) Corporate Outreach Stages
        ('corp_s1', 'corporate', 'Identified / Prospecting', '#64748b', 10, 1, 'open'),
        ('corp_s2', 'corporate', 'Initial Pitch Sent', '#0ea5e9', 25, 2, 'open'),
        ('corp_s3', 'corporate', 'Follow-up / Cadence', '#8b5cf6', 40, 3, 'open'),
        ('corp_s4', 'corporate', 'Alignment Meeting', '#f59e0b', 65, 4, 'open'),
        ('corp_s5', 'corporate', 'CSR Proposal Submitted', '#ec4899', 85, 5, 'open'),
        ('corp_s6', 'corporate', 'Corporate Partner Secured', '#10b981', 100, 6, 'won'),
        ('corp_s7', 'corporate', 'Not Aligned / Dropped', '#ef4444', 0, 7, 'lost'),

        # (2) NGO Implementation Partners Stages
        ('ngo_s1', 'ngo', 'Referral / Identified', '#64748b', 10, 1, 'open'),
        ('ngo_s2', 'ngo', 'Initial Outreach', '#0ea5e9', 25, 2, 'open'),
        ('ngo_s3', 'ngo', 'Synergy & Capability Call', '#8b5cf6', 50, 3, 'open'),
        ('ngo_s4', 'ngo', 'Due Diligence / Field Review', '#f59e0b', 75, 4, 'open'),
        ('ngo_s5', 'ngo', 'MoU & Agreement Drafted', '#ec4899', 90, 5, 'open'),
        ('ngo_s6', 'ngo', 'Active Implementation Partner', '#10b981', 100, 6, 'won'),
        ('ngo_s7', 'ngo', 'Partnership Paused', '#ef4444', 0, 7, 'lost'),

        # (3) Grants / Fundraising / Fellowship Tracker Stages
        ('grant_s1', 'grants', 'Opportunity Identified', '#64748b', 10, 1, 'open'),
        ('grant_s2', 'grants', 'Concept Note / LOI Submitted', '#0ea5e9', 25, 2, 'open'),
        ('grant_s3', 'grants', 'Shortlisted / Under Review', '#8b5cf6', 50, 3, 'open'),
        ('grant_s4', 'grants', 'Full Application Submitted', '#f59e0b', 75, 4, 'open'),
        ('grant_s5', 'grants', 'Interview / Due Diligence', '#ec4899', 90, 5, 'open'),
        ('grant_s6', 'grants', 'Grant Awarded / Fellowship Won', '#10b981', 100, 6, 'won'),
        ('grant_s7', 'grants', 'Application Declined', '#ef4444', 0, 7, 'lost'),
    ]
    conn.executemany("INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type) VALUES (?, ?, ?, ?, ?, ?, ?)", stages)

    # 4. Companies (Partner Organizations, NGO Alliances, Philanthropic Donors)
    companies = [
        ('c1', 'TCS Foundation CSR', 'https://tcs.com/csr', 'Corporate CSR', '1000+', 'Mumbai, MH', 'u_admin', json.dumps(['Corporate-Partner', 'CSR-Grant'])),
        ('c2', 'Gramin Seva Community Alliance', 'https://graminseva.org', 'Grassroots NGO', '50-100', 'Pune, MH', 'u_member', json.dumps(['Implementation-Partner', 'Grassroots'])),
        ('c3', 'Azim Premji Philanthropic Initiatives', 'https://azimpremjifoundation.org', 'Philanthropic Foundation', '500+', 'Bengaluru, KA', 'u_admin', json.dumps(['Grant-Donor', 'Institutional'])),
    ]
    conn.executemany("INSERT INTO companies (id, name, website, industry, size, location, owner_id, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", companies)

    # 5. Contacts (Outreach Champions & Program Leads)
    contacts = [
        ('ct1', 'Aditi', 'Sharma', 'aditi.sharma@tcs.com', '+91-98201-11223', '+919820111223', 'https://linkedin.com/in/aditi-sharma-csr', 'Head of Corporate Social Responsibility', 'c1', 'LinkedIn Outreach', 'u_admin', 'Meeting Scheduled', json.dumps(['CSR Champion', 'Corporate Partner']), 2, '2026-11-28'),
        ('ct2', 'Rohan', 'Deshmukh', 'rohan@graminseva.org', '+91-98230-44556', '+919823044556', 'https://linkedin.com/in/rohan-deshmukh-ngo', 'Executive Director', 'c2', 'Community Referral', 'u_member', 'In Discussion', json.dumps(['Field Delivery Lead', 'Grassroots']), 1, '2026-11-28'),
        ('ct3', 'Dr. Sunita', 'Sen', 'sunita.sen@azimpremjifoundation.org', '+91-98450-77889', '+919845077889', 'https://linkedin.com/in/sunita-sen-phd', 'Senior Grants & Fellowship Officer', 'c3', 'RFP / Open Grant Call', 'u_admin', 'Under Review', json.dumps(['Grant Officer', 'Fellowship']), 1, '2026-11-27'),
    ]
    conn.executemany("INSERT INTO contacts (id, first_name, last_name, email, phone, whatsapp, linkedin, title, company_id, source, owner_id, status, tags, outreach_touches, last_contacted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", contacts)

    # 6. Deals (Outreach Initiatives across the 3 pipelines)
    deals = [
        ('d1', 'TCS CSR - Digital Literacy & Youth Skilling Sprint', 'ct1', 'c1', 'corporate', 'corp_s4', 0, '', 65, '2026-12-10', 'u_admin', 'LinkedIn Outreach', None, None, json.dumps(['Youth Skills & Digital Literacy', 'Corporate CSR'])),
        ('d2', 'Gramin Seva - Community Health On-Ground Implementation MoU', 'ct2', 'c2', 'ngo', 'ngo_s3', 0, '', 50, '2026-12-12', 'u_member', 'Community Referral', None, None, json.dumps(['Health Equity & Community Care', 'Implementation Partner'])),
        ('d3', 'APPI 2027 Fellowship & Grassroots Grant Application', 'ct3', 'c3', 'grants', 'grant_s2', 0, '', 25, '2026-12-20', 'u_admin', 'RFP Grant Cycle', None, None, json.dumps(['Grant & Foundation Alignment', 'Fellowship Tracker'])),
    ]
    conn.executemany("INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, currency, probability, closing_date, owner_id, source, lost_reason, lost_note, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", deals)

    # 7. Products (Outreach Service Programs / Focus Pillars)
    products = [
        ('prd1', 'Community Health Delivery Pod', 0, 'On-ground healthcare alliance mobilization'),
        ('prd2', 'Digital Literacy & Skilling Program', 0, 'Corporate CSR youth training framework'),
        ('prd3', 'Grassroots Fellowship Cadence', 0, 'Annual fellowship cohort & grant application tracker'),
    ]
    conn.executemany("INSERT INTO products (id, name, price, description) VALUES (?, ?, ?, ?)", products)

    # 8. Touchpoints (Realistic sample interactions)
    touchpoints = [
        ('tp1', 'ct1', 'd1', 'Meeting', 'Received', 'Meeting booked', 'Introductory meeting with Aditi completed. Presented Sama skilling metrics. Scheduled CSR review call.', 'u_admin', '2026-11-28 14:00'),
        ('tp2', 'ct2', 'd2', 'Call', 'Sent', 'Call completed', 'Spoke with Rohan regarding field coverage. Gramin Seva ready to formalize MoU for district healthcare rollout.', 'u_member', '2026-11-28 11:30'),
    ]
    conn.executemany("INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", touchpoints)

    # 9. Tasks (Actionable follow-ups)
    tasks = [
        ('tsk1', 'Send CSR alignment deck and program KPIs to Aditi Sharma', '2026-11-29', 'High', 'Pending', 'u_admin', 'deal', 'd1', '2026-11-29 15:00'),
        ('tsk2', 'Draft preliminary MoU scope for Gramin Seva field deployment', '2026-11-30', 'Medium', 'Pending', 'u_member', 'deal', 'd2', '2026-11-30 11:00'),
    ]
    conn.executemany("INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id, reminder_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", tasks)

    # 10. Templates (Tailored outreach copy for the three tracks)
    templates = [
        ('t1', 'Corporate CSR - Partnership Outreach', 'LinkedIn', 'Partnering on Youth Skilling with {{company}}', 'Hi {{first_name}},\n\nI came across {{company}}’s inspiring commitment to community development. At Sama, we mobilize youth digital literacy programs that create measurable social impact.\n\nWe would love to explore a joint CSR initiative or employee volunteering opportunity with {{company}}.\n\nWould you be open to a brief 15-minute alignment call next week?\n\nWarm regards,\n{{owner}}'),
        ('t2', 'NGO Partner - MoU & Collaboration Inquiry', 'Email', 'Collaboration with {{company}} on Community Health Outreach', 'Dear {{first_name}},\n\nWe admire {{company}}’s grassroots work in community welfare. Sama is looking to collaborate with credible implementation partners to expand our on-ground outreach.\n\nWe would love to discuss co-deployment and formalizing an MoU for the upcoming quarter.\n\nCould we connect this week?\n\nBest regards,\n{{owner}}'),
        ('t3', 'Grant & Fellowship - Concept Note Follow-up', 'Email', 'Concept Note Submission: Sama Fellowship & Outreach Grant', 'Dear {{first_name}},\n\nThank you for reviewing our concept note for the upcoming fellowship cycle. We have attached our audited impact reports and program roadmap.\n\nPlease let us know if any additional due diligence documents are required.\n\nRespectfully,\n{{owner}}')
    ]
    conn.executemany("INSERT INTO templates (id, name, channel, subject, body) VALUES (?, ?, ?, ?, ?)", templates)
