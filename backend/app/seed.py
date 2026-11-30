import json

def populate_seed_data(conn):
    # 1. Users - Seeded with real Sama team members
    users = [
        ('u_ganesh', 'Ganesh Pawar', 'ganesh@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
        ('u_admin', 'Ganesh Pawar', 'ganesh@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
        ('u_brendon', 'Brendon Fernandes', 'brendon@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
        ('u_aritra', 'Aritra', 'aritra@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=100&h=100&fit=crop&crop=faces'),
        ('u_manisha', 'Manisha', 'manisha@thesama.in', 'Admin', 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=100&h=100&fit=crop&crop=faces'),
        ('u_sahil', 'Sahil', 'sahil@thesama.in', 'Member', 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=100&h=100&fit=crop&crop=faces'),
        ('u_pradeep', 'Pradeep', 'pradeep@thesama.in', 'Member', 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=100&h=100&fit=crop&crop=faces'),
        ('u_rinki', 'Rinki', 'rinki@thesama.in', 'Member', 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=100&h=100&fit=crop&crop=faces'),
        ('u_anumita', 'Anumita', 'anumita@thesama.in', 'Member', 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=100&h=100&fit=crop&crop=faces'),
        ('u_jyoti', 'Jyoti', 'jyoti@thesama.in', 'Member', 'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=100&h=100&fit=crop&crop=faces'),
        ('u_shivansh', 'Shivansh', 'shivansh@thesama.in', 'Member', 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=100&h=100&fit=crop&crop=faces'),
        ('u_ragini', 'Ragini', 'ragini@thesama.in', 'Member', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
        ('u_chelsy', 'Chelsy', 'chelsy@thesama.in', 'Member', 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=100&h=100&fit=crop&crop=faces'),
        ('u_smriti', 'Smriti', 'smriti@thesama.in', 'Member', 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?w=100&h=100&fit=crop&crop=faces'),
        ('u_soumili', 'Soumili', 'soumili@thesama.in', 'Member', 'https://images.unsplash.com/photo-1529626455594-4ff0802cfb7e?w=100&h=100&fit=crop&crop=faces'),
        ('u_shweta', 'Shweta', 'shweta@thesama.in', 'Member', 'https://images.unsplash.com/photo-1548142813-c348350df52b?w=100&h=100&fit=crop&crop=faces'),
        ('u_vishwanath', 'Vishwanath', 'vishwanath@thesama.in', 'Member', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
        ('u_bhavesh', 'Bhavesh', 'bhavesh@thesama.in', 'Member', 'https://images.unsplash.com/photo-1522075469751-3a6694fb2f61?w=100&h=100&fit=crop&crop=faces'),
        ('u_bhavik', 'Bhavik', 'bhavik@thesama.in', 'Member', 'https://images.unsplash.com/photo-1539571696357-5a69c17a67c6?w=100&h=100&fit=crop&crop=faces'),
        ('u_aditya', 'Aditya', 'aditya@thesama.in', 'Member', 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=100&h=100&fit=crop&crop=faces'),
    ]
    # Filter unique IDs
    seen = set()
    unique_users = []
    for u in users:
        if u[0] not in seen:
            seen.add(u[0])
            unique_users.append(u)
    conn.executemany("INSERT OR IGNORE INTO users (id, name, email, role, avatar) VALUES (?, ?, ?, ?, ?)", unique_users)

    # 2. Three Pipelines - NGO and Social Impact Aligned
    pipelines = [
        ('corporate', 'Corporate Outreach', 'CSR partnerships, corporate sponsorship, laptop/hardware drives & employee volunteering', 1),
        ('ngo', 'NGO Implementation Partners', 'Grassroots co-delivery partners, community orgs & MoU alliances', 0),
        ('grants', 'Grants / Fundraising / Fellowship Tracker', 'Philanthropic foundations, institutional grant cycles & fellowship awards', 0),
    ]
    conn.executemany("INSERT OR IGNORE INTO pipelines (id, name, description, is_default) VALUES (?, ?, ?, ?)", pipelines)

    # 3. Pipeline Specific Lifecycle Stages (NGO Focused with 2-Step Donation Milestones)
    stages = [
        # (1) Corporate Outreach Stages
        ('corp_s1', 'corporate', 'Identified / Prospecting', '#64748b', 10, 1, 'open'),
        ('corp_s2', 'corporate', 'Initial Outreach / Pitch Sent', '#0ea5e9', 25, 2, 'open'),
        ('corp_s3', 'corporate', 'Follow-up & Alignment Call', '#8b5cf6', 45, 3, 'open'),
        ('corp_s4', 'corporate', 'CSR Proposal / MoU Submitted', '#f59e0b', 75, 4, 'open'),
        ('corp_s5', 'corporate', 'First Donation / Grant Received', '#10b981', 100, 5, 'won'),
        ('corp_s6', 'corporate', 'Multiple / Recurring Contributions Received', '#059669', 100, 6, 'won'),
        ('corp_s7', 'corporate', 'Outreach Paused / Not Aligned', '#ef4444', 0, 7, 'lost'),

        # (2) NGO Implementation Partners Stages
        ('ngo_s1', 'ngo', 'Referral / Identified', '#64748b', 10, 1, 'open'),
        ('ngo_s2', 'ngo', 'Initial Connect & Capability Review', '#0ea5e9', 25, 2, 'open'),
        ('ngo_s3', 'ngo', 'Synergy Call & Field Due Diligence', '#8b5cf6', 50, 3, 'open'),
        ('ngo_s4', 'ngo', 'MoU & Alliance Drafted', '#f59e0b', 75, 4, 'open'),
        ('ngo_s5', 'ngo', 'Active Implementation Partner Onboarded', '#10b981', 100, 5, 'won'),
        ('ngo_s6', 'ngo', 'Multi-Region Program Expansion', '#059669', 100, 6, 'won'),
        ('ngo_s7', 'ngo', 'Partnership Paused', '#ef4444', 0, 7, 'lost'),

        # (3) Grants / Fundraising / Fellowship Tracker Stages
        ('grant_s1', 'grants', 'Opportunity Identified / RFP Sourced', '#64748b', 10, 1, 'open'),
        ('grant_s2', 'grants', 'Concept Note / LOI Submitted', '#0ea5e9', 25, 2, 'open'),
        ('grant_s3', 'grants', 'Shortlisted & Under Review', '#8b5cf6', 50, 3, 'open'),
        ('grant_s4', 'grants', 'Full Application / Due Diligence', '#f59e0b', 75, 4, 'open'),
        ('grant_s5', 'grants', 'First Grant Disbursed / Awarded', '#10b981', 100, 5, 'won'),
        ('grant_s6', 'grants', 'Multi-Year Grant / Renewal Partner', '#059669', 100, 6, 'won'),
        ('grant_s7', 'grants', 'Application Declined / Not Selected', '#ef4444', 0, 7, 'lost'),
    ]
    conn.executemany("INSERT OR IGNORE INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type) VALUES (?, ?, ?, ?, ?, ?, ?)", stages)

    # 4. Products / Impact Offerings
    products = [
        ('prd1', 'Digital Literacy & Laptop Drive', 0, '[Corporate CSR Track] Mobilizing donated hardware and digital learning labs for students'),
        ('prd2', 'Community Healthcare Delivery Pod', 0, '[Grassroots Implementation Track] On-ground health equity mobilizations with NGO alliances'),
        ('prd3', 'Grassroots Fellowship Cohort Cadence', 0, '[Fellowship Cohort Track] Annual youth changemaker cohorts & foundation grant awards'),
    ]
    conn.executemany("INSERT OR IGNORE INTO products (id, name, price, description) VALUES (?, ?, ?, ?)", products)

    # 5. Templates (Outreach communication templates for team)
    templates = [
        ('t1', 'Corporate CSR - Partnership & Hardware Outreach', 'Email', 'Partnering with Sama on Digital Literacy & Hardware Support for {{company}}', 'Hi {{first_name}},\n\nI came across {{company}}’s inspiring social development initiatives. At Sama, we mobilize digital literacy and hardware drives (laptops, learning pods) for underserved youth.\n\nWe would love to explore a CSR partnership or hardware donation drive with {{company}}.\n\nWould you be open to a 15-minute alignment call next week?\n\nWarm regards,\n{{owner}}'),
        ('t2', 'NGO Partner - MoU & Collaboration Inquiry', 'Email', 'Collaboration with {{company}} on Grassroots Outreach & Implementation', 'Dear {{first_name}},\n\nWe admire {{company}}’s grassroots work in community welfare. Sama is looking to collaborate with credible implementation partners to expand our on-ground outreach.\n\nWe would love to discuss co-deployment and formalizing an MoU for the upcoming quarter.\n\nCould we connect this week?\n\nBest regards,\n{{owner}}'),
        ('t3', 'Grant & Fellowship - Concept Note Follow-up', 'Email', 'Concept Note Submission: Sama Impact Initiatives & Grant Cycle', 'Dear {{first_name}},\n\nThank you for reviewing our concept note for the upcoming fellowship and outreach cycle. We have attached our audited impact reports and program roadmap.\n\nPlease let us know if any additional due diligence documents are required.\n\nRespectfully,\n{{owner}}')
    ]
    conn.executemany("INSERT OR IGNORE INTO templates (id, name, channel, subject, body) VALUES (?, ?, ?, ?, ?)", templates)

