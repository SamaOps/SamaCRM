import json

def populate_seed_data(conn):
    # 1. Users
    users = [
        ('u1', 'Sahil', 'sahil@sama.com', 'Admin', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
        ('u2', 'Aritra', 'aritra@sama.com', 'Member', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
        ('u3', 'Ganesh', 'ganesh@sama.com', 'Member', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=100&h=100&fit=crop&crop=faces'),
        ('u4', 'Priya', 'priya@sama.com', 'Member', 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=100&h=100&fit=crop&crop=faces'),
    ]
    conn.executemany("INSERT INTO users (id, name, email, role, avatar) VALUES (?, ?, ?, ?, ?)", users)

    # 2. Pipelines
    pipelines = [
        ('outreach', 'Outreach Pipeline', 'Primary outbound outreach sales funnel', 1),
        ('partnerships', 'Partnerships Pipeline', 'Channel partners and alliances', 0)
    ]
    conn.executemany("INSERT INTO pipelines (id, name, description, is_default) VALUES (?, ?, ?, ?)", pipelines)

    # 3. Stages
    stages = [
        ('s1', 'outreach', 'New Lead', '#64748b', 10, 1, 'open'),
        ('s2', 'outreach', 'Contacted', '#0ea5e9', 25, 2, 'open'),
        ('s3', 'outreach', 'Replied', '#8b5cf6', 45, 3, 'open'),
        ('s4', 'outreach', 'Meeting Scheduled', '#f59e0b', 70, 4, 'open'),
        ('s5', 'outreach', 'Proposal Sent', '#ec4899', 85, 5, 'open'),
        ('s6', 'outreach', 'Won', '#10b981', 100, 6, 'won'),
        ('s7', 'outreach', 'Lost', '#ef4444', 0, 7, 'lost'),

        ('p1', 'partnerships', 'Identified', '#64748b', 10, 1, 'open'),
        ('p2', 'partnerships', 'In Discussion', '#f59e0b', 50, 2, 'open'),
        ('p3', 'partnerships', 'Active Partner', '#10b981', 100, 3, 'won'),
        ('p4', 'partnerships', 'Dropped', '#ef4444', 0, 4, 'lost'),
    ]
    conn.executemany("INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type) VALUES (?, ?, ?, ?, ?, ?, ?)", stages)

    # 4. Companies (Partner Organizations / Foundations)
    companies = [
        ('c1', 'Acme Health Foundation', 'https://acmehealth.io', 'Health & Community', '50-200', 'San Francisco, CA', 'u1', json.dumps(['Foundation', 'Health-Equity'])),
        ('c2', 'Vertex AI Alliance', 'https://vertexai.com', 'Education & Tech Access', '20-50', 'Austin, TX', 'u1', json.dumps(['Partner-NGO', 'Youth-Skills'])),
    ]
    conn.executemany("INSERT INTO companies (id, name, website, industry, size, location, owner_id, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", companies)

    # 5. Contacts (Outreach Leaders)
    contacts = [
        ('ct1', 'Elena', 'Rostova', 'elena@acmehealth.io', '+1-415-555-0192', '+14155550192', 'https://linkedin.com/in/elena-rostova', 'Director of Partnerships', 'c1', 'Cold LinkedIn', 'u1', 'Meeting Scheduled', json.dumps(['Partner Lead', 'VIP']), 3, '2026-11-26'),
        ('ct2', 'Marcus', 'Chen', 'marcus@vertexai.com', '+1-512-555-0144', '+15125550144', 'https://linkedin.com/in/marcus-chen', 'Head of Community Outreach', 'c2', 'Cold Email', 'u1', 'Contacted', json.dumps(['Program Lead']), 1, '2026-11-27'),
    ]
    conn.executemany("INSERT INTO contacts (id, first_name, last_name, email, phone, whatsapp, linkedin, title, company_id, source, owner_id, status, tags, outreach_touches, last_contacted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", contacts)

    # 6. Deals (Outreach Initiatives)
    deals = [
        ('d1', 'Acme Health - Community Health Outreach Sprint', 'ct1', 'c1', 'outreach', 's4', 0, '', 70, '2026-12-15', 'u1', 'Cold LinkedIn', None, None, json.dumps(['Health Equity', 'Community-Sprint'])),
        ('d2', 'Vertex AI - Youth Tech Mentorship Initiative', 'ct2', 'c2', 'outreach', 's2', 0, '', 25, '2026-12-20', 'u1', 'Cold Email', None, None, json.dumps(['Youth Skills', 'Education'])),
    ]
    conn.executemany("INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, currency, probability, closing_date, owner_id, source, lost_reason, lost_note, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", deals)

    # 7. Products (Outreach Service Programs)
    products = [
        ('prd1', 'Community Outreach Pod', 0, 'Volunteer & community partner mobilization sequence'),
        ('prd2', 'Institutional Grant Initiative', 0, 'Foundation and grant outreach cadence'),
        ('prd3', 'Youth Empowerment Program', 0, 'Workshops and youth skills partnership framework'),
    ]
    conn.executemany("INSERT INTO products (id, name, price, description) VALUES (?, ?, ?, ?)", products)

    # 8. Touchpoints (2 clean sample touchpoints)
    touchpoints = [
        ('tp1', 'ct1', 'd1', 'Meeting', 'Received', 'Meeting booked', 'Partnership discovery call completed. Elena agreed to community pilot review meeting for Thursday 2 PM.', 'u1', '2026-11-26 14:00'),
        ('tp2', 'ct2', 'd2', 'Email', 'Sent', 'Replied', 'Initial outreach sent regarding youth skills alliance. Marcus replied requesting pilot scope document.', 'u1', '2026-11-27 10:15'),
    ]
    conn.executemany("INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", touchpoints)

    # 9. Tasks (2 clean follow-up tasks)
    tasks = [
        ('tsk1', 'Send community pilot agenda & briefing doc to Elena Rostova', '2026-11-27', 'High', 'Pending', 'u1', 'deal', 'd1', '2026-11-27 15:00'),
        ('tsk2', 'Follow up with Marcus Chen with youth skills framework document', '2026-11-28', 'Medium', 'Pending', 'u1', 'deal', 'd2', '2026-11-28 11:00'),
    ]
    conn.executemany("INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id, reminder_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", tasks)

    # 10. Templates
    templates = [
        ('t1', 'Outreach - Growth Scaling Focus', 'Email', 'Scaling qualified meetings at {{company}}', 'Hi {{first_name}},\n\nI noticed {{company}} is rapidly expanding its outreach footprint this quarter. Most teams find keeping the calendar booked with decision-makers is the #1 hurdle.\n\nAt Sama, we build dedicated outbound pods tailored specifically to your TAM.\n\nWould you be open to a 10-minute sync this Thursday?\n\nBest regards,\n{{owner}}'),
        ('t2', 'LinkedIn Connection - Quick Pitch', 'LinkedIn', '', 'Hi {{first_name}}, love what you are building at {{company}}! We build dedicated SDR pods to supercharge outbound meetings. Would love to connect and share benchmarks.\n\n- {{owner}}')
    ]
    conn.executemany("INSERT INTO templates (id, name, channel, subject, body) VALUES (?, ?, ?, ?, ?)", templates)
