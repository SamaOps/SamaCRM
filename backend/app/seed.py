import json

def populate_seed_data(conn):
    # 1. Users
    users = [
        ('u1', 'Sahil', 'sahil@sama.com', 'Admin', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
        ('u2', 'Aritra', 'aritra@sama.com', 'Member', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
        ('u3', 'Ganesh', 'ganesh@sama.com', 'Member', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=100&h=100&fit=crop&crop=faces'),
        ('u4', 'Priya', 'priya@sama.com', 'Member', 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=100&h=100&fit=crop&crop=faces'),
        ('u5', 'David', 'david@sama.com', 'Viewer', 'https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=100&h=100&fit=crop&crop=faces'),
    ]
    conn.executemany("INSERT INTO users (id, name, email, role, avatar) VALUES (?, ?, ?, ?, ?)", users)

    # 2. Pipelines
    pipelines = [
        ('outreach', 'Outreach Pipeline', 'Primary outbound outreach sales funnel', 1),
        ('partnerships', 'Partnerships Pipeline', 'Channel partners, ecosystem alliances and integrations', 0)
    ]
    conn.executemany("INSERT INTO pipelines (id, name, description, is_default) VALUES (?, ?, ?, ?)", pipelines)

    # 3. Stages
    stages = [
        ('s1', 'outreach', 'New Lead', '#64748b', 10, 1, 'open'),
        ('s2', 'outreach', 'Contacted', '#0ea5e9', 20, 2, 'open'),
        ('s3', 'outreach', 'Replied', '#8b5cf6', 40, 3, 'open'),
        ('s4', 'outreach', 'Meeting Scheduled', '#f59e0b', 60, 4, 'open'),
        ('s5', 'outreach', 'Proposal Sent', '#ec4899', 75, 5, 'open'),
        ('s6', 'outreach', 'Negotiation', '#6366f1', 90, 6, 'open'),
        ('s7', 'outreach', 'Won', '#10b981', 100, 7, 'won'),
        ('s8', 'outreach', 'Lost', '#ef4444', 0, 8, 'lost'),

        ('p1', 'partnerships', 'Identified', '#64748b', 10, 1, 'open'),
        ('p2', 'partnerships', 'Intro Made', '#0ea5e9', 25, 2, 'open'),
        ('p3', 'partnerships', 'In Discussion', '#f59e0b', 50, 3, 'open'),
        ('p4', 'partnerships', 'Agreement', '#8b5cf6', 80, 4, 'open'),
        ('p5', 'partnerships', 'Active Partner', '#10b981', 100, 5, 'won'),
        ('p6', 'partnerships', 'Dropped', '#ef4444', 0, 6, 'lost'),
    ]
    conn.executemany("INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type) VALUES (?, ?, ?, ?, ?, ?, ?)", stages)

    # 4. Companies
    companies = [
        ('c1', 'Acme Health Solutions', 'https://acmehealth.io', 'HealthTech', '50-200', 'San Francisco, CA', 'u1', json.dumps(['Enterprise', 'High-Value'])),
        ('c2', 'Nexus Retail Labs', 'https://nexusretail.com', 'E-commerce', '20-50', 'New York, NY', 'u2', json.dumps(['SaaS', 'Q4-Priority'])),
        ('c3', 'Horizon Logistics', 'https://horizonlogistics.co', 'Supply Chain', '200-500', 'Chicago, IL', 'u3', json.dumps(['Mid-Market'])),
        ('c4', 'Vertex AI Corp', 'https://vertexai.example', 'Artificial Intelligence', '50-100', 'Austin, TX', 'u1', json.dumps(['AI/ML', 'Seed'])),
        ('c5', 'BlueSky FinTech', 'https://blueskyfin.com', 'FinTech', '100-250', 'London, UK', 'u4', json.dumps(['FinTech', 'EMEA'])),
        ('c6', 'Stellar Media Works', 'https://stellarmedia.tv', 'Digital Media', '10-30', 'Los Angeles, CA', 'u2', json.dumps(['Media'])),
        ('c7', 'Prime Hospitality Group', 'https://primehospitality.org', 'Hospitality', '500+', 'Miami, FL', 'u3', json.dumps(['Enterprise'])),
        ('c8', 'GreenWave Energy', 'https://greenwave.energy', 'CleanTech', '30-80', 'Denver, CO', 'u4', json.dumps(['CleanTech'])),
        ('c9', 'Orbit Security Labs', 'https://orbitsec.io', 'Cybersecurity', '100-200', 'Boston, MA', 'u1', json.dumps(['Security'])),
        ('c10', 'Vanguard Corp', 'https://vanguardcorp.biz', 'Consulting', '50-150', 'Seattle, WA', 'u3', json.dumps(['B2B'])),
        ('c11', 'Elevate Talent Tech', 'https://elevatetalent.ai', 'HR Tech', '20-50', 'Toronto, Canada', 'u2', json.dumps(['HRTech'])),
        ('c12', 'SwiftPay Global', 'https://swiftpay.global', 'Payments', '150-300', 'Singapore', 'u4', json.dumps(['FinTech', 'APAC'])),
    ]
    conn.executemany("INSERT INTO companies (id, name, website, industry, size, location, owner_id, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", companies)

    # 5. Contacts
    contacts = [
        ('ct1', 'Elena', 'Rostova', 'elena@acmehealth.io', '+1-415-555-0192', '+14155550192', 'https://linkedin.com/in/elena-rostova', 'VP of Growth', 'c1', 'Cold LinkedIn', 'u1', 'Negotiation', json.dumps(['Decision Maker', 'VIP']), 4, '2026-11-20'),
        ('ct2', 'Marcus', 'Chen', 'marcus@nexusretail.com', '+1-212-555-0144', '+12125550144', 'https://linkedin.com/in/marcus-chen', 'Head of Outreach', 'c2', 'Referral', 'u2', 'Proposal Sent', json.dumps(['Tech Lead']), 3, '2026-11-18'),
        ('ct3', 'Sarah', 'Jenkins', 'sarah.j@horizonlogistics.co', '+1-312-555-0188', '+13125550188', 'https://linkedin.com/in/sarah-jenkins', 'Chief Commercial Officer', 'c3', 'Inbound', 'u3', 'Replied', json.dumps(['C-Level']), 2, '2026-11-21'),
        ('ct4', 'Devin', 'Vance', 'devin@vertexai.example', '+1-512-555-0133', '+15125550133', 'https://linkedin.com/in/devin-vance', 'Founder & CEO', 'c4', 'Conference', 'u1', 'Meeting Scheduled', json.dumps(['Founder', 'VIP']), 3, '2026-11-16'),
        ('ct5', 'Charlotte', 'Taylor', 'c.taylor@blueskyfin.com', '+44-20-7946-0912', '+442079460912', 'https://linkedin.com/in/charlotte-taylor', 'Head of Partnerships', 'c5', 'Cold Email', 'u4', 'New Lead', json.dumps(['Partner Lead']), 0, '2026-11-16'),
        ('ct6', 'Liam', 'Gallagher', 'liam@stellarmedia.tv', '+1-310-555-0177', '+13105550177', 'https://linkedin.com/in/liam-gallagher', 'Managing Director', 'c6', 'Outbound', 'u2', 'Contacted', json.dumps(['Media']), 1, '2026-11-18'),
        ('ct7', 'Arjun', 'Patel', 'arjun@acmehealth.io', '+1-415-555-0199', '+14155550199', 'https://linkedin.com/in/arjun-patel', 'Director of Technology', 'c1', 'Cold LinkedIn', 'u1', 'Negotiation', json.dumps(['Technical']), 4, '2026-11-18'),
        ('ct8', 'Sophia', 'Martinez', 'smartinez@primehospitality.org', '+1-305-555-0122', '+13055550122', 'https://linkedin.com/in/sophia-martinez', 'VP Operations', 'c7', 'Referral', 'u3', 'Won', json.dumps(['Signed']), 5, '2026-11-14'),
        ('ct9', 'Julian', 'Kroll', 'jkroll@greenwave.energy', '+1-303-555-0155', '+13035550155', 'https://linkedin.com/in/julian-kroll', 'Head of Strategy', 'c8', 'Inbound', 'u4', 'New Lead', json.dumps(['CleanTech']), 0, '2026-11-20'),
        ('ct10', 'Rachel', 'Kim', 'rachel@orbitsec.io', '+1-617-555-0144', '+16175550144', 'https://linkedin.com/in/rachel-kim', 'Chief Information Security Officer', 'c9', 'Cold LinkedIn', 'u1', 'Contacted', json.dumps(['Security']), 2, '2026-11-22'),
        ('ct11', 'Thomas', 'Wright', 'twright@vanguardcorp.biz', '+1-206-555-0199', '+12065550199', 'https://linkedin.com/in/thomas-wright', 'Principal Partner', 'c10', 'Conference', 'u3', 'Replied', json.dumps(['Executive']), 2, '2026-11-23'),
        ('ct12', 'Aisha', 'Bello', 'aisha@elevatetalent.ai', '+1-416-555-0182', '+14165550182', 'https://linkedin.com/in/aisha-bello', 'Founder & CEO', 'c11', 'Outbound', 'u2', 'Proposal Sent', json.dumps(['Founder']), 3, '2026-11-24'),
        ('ct13', 'Kenji', 'Sato', 'kenji@swiftpay.global', '+65-6789-0123', '+6567890123', 'https://linkedin.com/in/kenji-sato', 'APAC Regional Director', 'c12', 'Partnership Inquiry', 'u4', 'Meeting Scheduled', json.dumps(['Global']), 3, '2026-11-25'),
        ('ct14', 'Chloe', 'Bennett', 'c.bennett@nexusretail.com', '+1-212-555-0177', '+12125550177', 'https://linkedin.com/in/chloe-bennett', 'VP Digital Channels', 'c2', 'Cold Email', 'u2', 'Contacted', json.dumps(['Retail']), 1, '2026-11-23'),
        ('ct15', 'Lucas', 'Moura', 'lucas@greenwave.energy', '+1-303-555-0188', '+13035550188', 'https://linkedin.com/in/lucas-moura', 'COO', 'c8', 'Referral', 'u4', 'New Lead', json.dumps(['Operations']), 0, '2026-11-23'),
        ('ct16', 'Emily', 'Watson', 'ewatson@acmehealth.io', '+1-415-555-0112', '+14155550112', 'https://linkedin.com/in/emily-watson', 'Procurement Specialist', 'c1', 'Inbound', 'u1', 'Negotiation', json.dumps(['Finance']), 3, '2026-11-24'),
        ('ct17', 'Vikram', 'Malhotra', 'vikram@vertexai.example', '+1-512-555-0199', '+15125550199', 'https://linkedin.com/in/vikram-malhotra', 'Head of Sales Engineering', 'c4', 'Conference', 'u1', 'Meeting Scheduled', json.dumps(['Pre-Sales']), 2, '2026-11-24'),
        ('ct18', 'Hannah', 'Abbott', 'hannah@stellarmedia.tv', '+1-310-555-0133', '+13105550133', 'https://linkedin.com/in/hannah-abbott', 'Creative Producer', 'c6', 'Outbound', 'u2', 'Lost', json.dumps(['Unresponsive']), 2, '2026-11-10'),
        ('ct19', 'Nate', 'Fisher', 'nfisher@vanguardcorp.biz', '+1-206-555-0144', '+12065550144', 'https://linkedin.com/in/nate-fisher', 'VP Business Development', 'c10', 'Cold Email', 'u3', 'Replied', json.dumps(['BizDev']), 2, '2026-11-25'),
        ('ct20', 'Olivia', 'Rhodes', 'orhodes@orbitsec.io', '+1-617-555-0188', '+16175550188', 'https://linkedin.com/in/olivia-rhodes', 'Lead Architect', 'c9', 'Cold LinkedIn', 'u1', 'Contacted', json.dumps(['Architect']), 1, '2026-11-25'),
        ('ct21', 'Daniel', 'Gomez', 'dgomez@primehospitality.org', '+1-305-555-0166', '+13055550166', 'https://linkedin.com/in/daniel-gomez', 'Corporate IT Director', 'c7', 'Referral', 'u3', 'Won', json.dumps(['Signed']), 4, '2026-11-06'),
        ('ct22', 'Jessica', 'Alvarez', 'jalvarez@swiftpay.global', '+65-6789-0144', '+6567890144', 'https://linkedin.com/in/jessica-alvarez', 'Senior Product Manager', 'c12', 'Partnership Inquiry', 'u4', 'Meeting Scheduled', json.dumps(['Product']), 2, '2026-11-26'),
        ('ct23', 'Robert', 'Pires', 'rpires@blueskyfin.com', '+44-20-7946-0988', '+442079460988', 'https://linkedin.com/in/robert-pires', 'Managing Director EMEA', 'c5', 'Cold Email', 'u4', 'New Lead', json.dumps(['C-Level']), 0, '2026-11-26'),
        ('ct24', 'Zoe', 'Kravitz', 'zoe@elevatetalent.ai', '+1-416-555-0111', '+14165550111', 'https://linkedin.com/in/zoe-kravitz', 'VP Engineering', 'c11', 'Outbound', 'u2', 'Proposal Sent', json.dumps(['Engineering']), 3, '2026-11-26'),
        ('ct25', 'Sam', 'Altman-Wong', 'swong@horizonlogistics.co', '+1-312-555-0144', '+13125550144', 'https://linkedin.com/in/sam-wong', 'VP Fleet Innovation', 'c3', 'Inbound', 'u3', 'Replied', json.dumps(['Innovation']), 2, '2026-11-27')
    ]
    conn.executemany("INSERT INTO contacts (id, first_name, last_name, email, phone, whatsapp, linkedin, title, company_id, source, owner_id, status, tags, outreach_touches, last_contacted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", contacts)

    # 6. Deals
    deals = [
        ('d1', 'Acme Health - Enterprise Outreach Pod', 'ct1', 'c1', 'outreach', 's6', 48000, '$', 90, '2026-12-05', 'u1', 'Cold LinkedIn', None, None, json.dumps(['Enterprise', 'High-ARR'])),
        ('d2', 'Nexus Retail - Multi-Channel Scale', 'ct2', 'c2', 'outreach', 's5', 24000, '$', 75, '2026-12-12', 'u2', 'Referral', None, None, json.dumps(['Q4-Close'])),
        ('d3', 'Horizon Logistics - Outbound SDR Pilot', 'ct3', 'c3', 'outreach', 's3', 15000, '$', 40, '2026-12-20', 'u3', 'Inbound', None, None, json.dumps(['Pilot'])),
        ('d4', 'Vertex AI - Founder Outbound Sprint', 'ct4', 'c4', 'outreach', 's4', 36000, '$', 60, '2026-11-24', 'u1', 'Conference', None, None, json.dumps(['AI', 'Overdue'])),
        ('d5', 'BlueSky FinTech - UK Expansion', 'ct5', 'c5', 'outreach', 's1', 28000, '$', 10, '2026-12-31', 'u4', 'Cold Email', None, None, json.dumps(['UK'])),
        ('d6', 'Stellar Media - Creator Outreach', 'ct6', 'c6', 'outreach', 's2', 12000, '$', 20, '2026-12-15', 'u2', 'Outbound', None, None, json.dumps(['Media'])),
        ('d7', 'Prime Hospitality - National Rollout', 'ct8', 'c7', 'outreach', 's7', 62000, '$', 100, '2026-11-15', 'u3', 'Referral', None, None, json.dumps(['Won'])),
        ('d8', 'Stellar Media - Brand Sprint', 'ct18', 'c6', 'outreach', 's8', 9500, '$', 0, '2026-11-18', 'u2', 'Outbound', 'Budget / Price', 'Budget reduced for Q4', json.dumps(['Lost'])),
        ('d9', 'Orbit Security - CISO Outreach Engine', 'ct10', 'c9', 'outreach', 's2', 32000, '$', 20, '2026-12-18', 'u1', 'Cold LinkedIn', None, None, json.dumps(['Security'])),
        ('d10', 'Vanguard Corp - Executive Lead Gen', 'ct11', 'c10', 'outreach', 's3', 18000, '$', 40, '2026-12-22', 'u3', 'Conference', None, None, json.dumps(['Exec'])),
        ('d11', 'Elevate Talent - HR SaaS Outreach', 'ct12', 'c11', 'outreach', 's5', 22000, '$', 75, '2026-12-10', 'u2', 'Outbound', None, None, json.dumps(['HRTech'])),
        ('d12', 'GreenWave Energy - CleanTech Launch', 'ct9', 'c8', 'outreach', 's1', 14000, '$', 10, '2027-01-15', 'u4', 'Inbound', None, None, json.dumps(['CleanTech'])),
        ('d13', 'Acme Health - Telehealth Unit', 'ct7', 'c1', 'outreach', 's6', 35000, '$', 90, '2026-12-08', 'u1', 'Cold LinkedIn', None, None, json.dumps(['HealthTech'])),
        ('d14', 'Horizon - Midwest Regional Expansion', 'ct25', 'c3', 'outreach', 's4', 29000, '$', 60, '2026-12-16', 'u3', 'Inbound', None, None, json.dumps(['Expansion'])),

        ('d15', 'SwiftPay - Global Ecosystem Integration', 'ct13', 'c12', 'partnerships', 'p3', 50000, '$', 50, '2026-12-28', 'u4', 'Partnership Inquiry', None, None, json.dumps(['FinTech'])),
        ('d16', 'Nexus Retail - Co-Marketing Agreement', 'ct2', 'c2', 'partnerships', 'p4', 15000, '$', 80, '2026-12-05', 'u2', 'Referral', None, None, json.dumps(['Co-Marketing'])),
        ('d17', 'Vertex AI - Model Integration Partner', 'ct4', 'c4', 'partnerships', 'p5', 75000, '$', 100, '2026-11-20', 'u1', 'Conference', None, None, json.dumps(['Partner'])),
        ('d18', 'Orbit Security - MSSP Reseller Tier', 'ct10', 'c9', 'partnerships', 'p2', 40000, '$', 25, '2027-01-20', 'u1', 'Cold LinkedIn', None, None, json.dumps(['Reseller'])),
        ('d19', 'BlueSky FinTech - Banking API Alliance', 'ct23', 'c5', 'partnerships', 'p1', 30000, '$', 10, '2027-02-15', 'u4', 'Cold Email', None, None, json.dumps(['Alliance'])),
        ('d20', 'Elevate Talent - ATS Marketplace Listing', 'ct12', 'c11', 'partnerships', 'p6', 5000, '$', 0, '2026-11-25', 'u2', 'Outbound', 'Competitor Chosen', 'Selected existing partner', json.dumps(['Dropped']))
    ]
    conn.executemany("INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, currency, probability, closing_date, owner_id, source, lost_reason, lost_note, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", deals)

    # 7. Products
    products = [
        ('prd1', 'Outreach Starter Pod', 2500, 'Dedicated SDR, 500 verified prospects/mo, 3-touch sequence'),
        ('prd2', 'Dedicated SDR Growth Pod', 7500, 'Full-time SDR + copywriter, multi-channel (Email, LinkedIn, Calls)'),
        ('prd3', 'Enterprise Scale Outreach', 15000, '3 SDRs, custom AI research agents, TAM enrichment, CRM bi-directional sync'),
        ('prd4', 'Executive Inbound Engine', 5000, 'Founder brand building and inbound capture workflows'),
        ('prd5', 'AI Data Pipeline Integration', 22000, 'Custom enrichment connectors and bespoke lead qualification scoring')
    ]
    conn.executemany("INSERT INTO products (id, name, price, description) VALUES (?, ?, ?, ?)", products)

    # 8. Touchpoints (40 touchpoints)
    touchpoints = [
        ('tp1', 'ct1', 'd1', 'LinkedIn', 'Sent', 'Replied', 'Sent introductory message highlighting our healthtech pipeline benchmarks.', 'u1', '2026-11-12 10:30'),
        ('tp2', 'ct1', 'd1', 'Meeting', 'Received', 'Interested', 'Discovery call completed. Elena is excited about our multi-channel cadence.', 'u1', '2026-11-16 14:00'),
        ('tp3', 'ct1', 'd1', 'Email', 'Sent', 'Meeting booked', 'Sent commercial proposal for 1 Enterprise Pod ($48k ARR).', 'u1', '2026-11-20 09:15'),
        ('tp4', 'ct2', 'd2', 'Email', 'Sent', 'Replied', 'Marcus replied asking for references in E-commerce.', 'u2', '2026-11-13 11:00'),
        ('tp5', 'ct2', 'd2', 'Call', 'Sent', 'Interested', '15-min alignment call. Walked through deliverability rates and response stats.', 'u2', '2026-11-18 16:30'),
        ('tp6', 'ct3', 'd3', 'Email', 'Sent', 'No response', 'Sent initial value proposition email.', 'u3', '2026-11-14 08:45'),
        ('tp7', 'ct3', 'd3', 'LinkedIn', 'Sent', 'Replied', 'Sarah connected on LinkedIn and asked for a pitch deck.', 'u3', '2026-11-21 13:20'),
        ('tp8', 'ct4', 'd4', 'Call', 'Received', 'Meeting booked', 'Devin called back after seeing our conference slide.', 'u1', '2026-11-16 15:00'),
        ('tp9', 'ct5', 'd5', 'Email', 'Sent', 'No response', 'Outreach email #1 sent to Charlotte.', 'u4', '2026-11-16 11:10'),
        ('tp10', 'ct6', 'd6', 'LinkedIn', 'Sent', 'No response', 'Connection request with note sent to Liam.', 'u2', '2026-11-18 10:05'),
        ('tp11', 'ct8', 'd7', 'Meeting', 'Received', 'Interested', 'Final executive sign-off meeting. Contract confirmed!', 'u3', '2026-11-14 11:00'),
        ('tp12', 'ct10', 'd9', 'LinkedIn', 'Sent', 'Replied', 'Rachel acknowledged CISO survey message, requested whitepaper.', 'u1', '2026-11-22 09:30'),
        ('tp13', 'ct11', 'd10', 'Email', 'Sent', 'Replied', 'Thomas confirmed receiving proposal, reviewing with finance.', 'u3', '2026-11-23 14:15'),
        ('tp14', 'ct12', 'd11', 'Call', 'Sent', 'Meeting booked', 'Walked through ATS integration roadmap.', 'u2', '2026-11-24 17:00'),
        ('tp15', 'ct13', 'd15', 'Meeting', 'Received', 'Interested', 'Singapore APAC partner sync. Very positive momentum.', 'u4', '2026-11-25 08:00'),
        ('tp16', 'ct14', 'd2', 'Email', 'Sent', 'Replied', 'Chloe requested demo times for retail analytics pod.', 'u2', '2026-11-24 10:00'),
        ('tp17', 'ct16', 'd1', 'Email', 'Sent', 'Interested', 'Procurement questionnaire submitted to Emily.', 'u1', '2026-11-25 11:30'),
        ('tp18', 'ct17', 'd4', 'Meeting', 'Received', 'Meeting booked', 'Pre-sales technical architecture review with Vikram.', 'u1', '2026-11-25 16:00'),
        ('tp19', 'ct19', 'd10', 'WhatsApp', 'Sent', 'Replied', 'Nate confirmed meeting for Tuesday 2 PM.', 'u3', '2026-11-26 09:00'),
        ('tp20', 'ct20', 'd9', 'Email', 'Sent', 'Interested', 'Security architecture diagram forwarded to Olivia.', 'u1', '2026-11-26 14:30'),
        ('tp21', 'ct22', 'd15', 'LinkedIn', 'Sent', 'Replied', 'Jessica agreed on co-branded announcement draft.', 'u4', '2026-11-26 15:45'),
        ('tp22', 'ct24', 'd11', 'Meeting', 'Received', 'Interested', 'Technical review with Zoe Kravitz went very well.', 'u2', '2026-11-26 16:30'),
        ('tp23', 'ct25', 'd14', 'Call', 'Sent', 'Meeting booked', 'Sam booked regional pilot walkthrough for next week.', 'u3', '2026-11-27 10:15')
    ]
    conn.executemany("INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", touchpoints)

    # 9. Tasks
    tasks = [
        ('tsk1', 'Follow up on Acme Health Enterprise Proposal', '2026-11-26', 'High', 'Pending', 'u1', 'deal', 'd1', '2026-11-26 09:00'),
        ('tsk2', 'Send revised pricing breakdown to Marcus Chen', '2026-11-27', 'High', 'Pending', 'u2', 'deal', 'd2', '2026-11-27 10:00'),
        ('tsk3', 'Prepare demo slide deck for Devin Vance (Vertex AI)', '2026-11-27', 'High', 'Pending', 'u1', 'deal', 'd4', '2026-11-27 11:00'),
        ('tsk4', 'Schedule technical integration call with SwiftPay', '2026-11-28', 'Medium', 'Pending', 'u4', 'deal', 'd15', '2026-11-28 09:00'),
        ('tsk5', 'Send Follow-up #2 to Horizon Logistics (Sarah)', '2026-11-25', 'Medium', 'Pending', 'u3', 'contact', 'ct3', '2026-11-25 14:00'),
        ('tsk6', 'Log notes from conference debrief on Vanguard Corp', '2026-11-29', 'Low', 'Pending', 'u3', 'company', 'c10', '2026-11-29 10:00'),
        ('tsk7', 'Review NDA contract redlines from Nexus Retail', '2026-11-27', 'High', 'Pending', 'u2', 'deal', 'd16', '2026-11-27 15:00'),
        ('tsk8', 'Conduct TAM enrichment for Orbit Security', '2026-11-30', 'Medium', 'Pending', 'u1', 'company', 'c9', '2026-11-30 11:00'),
        ('tsk9', 'Send onboarding welcome pack to Prime Hospitality', '2026-11-18', 'Low', 'Completed', 'u3', 'deal', 'd7', '2026-11-18 10:00'),
        ('tsk10', 'Confirm catering for Sama Outreach Q4 Sprint offsite', '2026-11-27', 'Low', 'Pending', 'u1', 'none', '', '2026-11-27 16:00'),
        ('tsk11', 'Draft WhatsApp ping for Thomas Wright (Vanguard)', '2026-11-28', 'Medium', 'Pending', 'u3', 'contact', 'ct11', '2026-11-28 12:00'),
        ('tsk12', 'Update CRM probability weighting for Q1 pipeline', '2026-12-01', 'Medium', 'Pending', 'u1', 'none', '', '2026-12-01 10:00'),
        ('tsk13', 'Check WhatsApp message delivery for Kenji Sato', '2026-11-26', 'High', 'Pending', 'u4', 'contact', 'ct13', '2026-11-26 14:00'),
        ('tsk14', 'Review and approve new SDR Outreach template #5', '2026-11-24', 'Medium', 'Completed', 'u1', 'none', '', '2026-11-24 10:00'),
        ('tsk15', 'Audit monthly email deliverability and spam scores', '2026-11-20', 'High', 'Completed', 'u2', 'none', '', '2026-11-20 10:00')
    ]
    conn.executemany("INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id, reminder_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", tasks)

    # 10. Templates
    templates = [
        ('t1', 'Intro - Pain Point Focus', 'Email', 'Quick question regarding outbound scaling at {{company}}', 'Hi {{first_name}},\n\nI noticed {{company}} is rapidly expanding its commercial footprint this quarter. Most revenue leaders we talk with find that scaling qualified meetings without hiring 5 SDRs is their #1 bottleneck.\n\nAt Sama, we build high-precision outreach engines tailored to your exact TAM.\n\nWould you have 10 minutes this Thursday for a brief chat?\n\nBest regards,\n{{owner}}'),
        ('t2', 'Follow-Up #1 - Social Proof & Metric', 'Email', 'Re: Quick question regarding outbound scaling at {{company}}', 'Hi {{first_name}},\n\nCircling back on this. We recently helped a similar team in your industry generate 42 qualified demo meetings in their first 30 days.\n\nI put together 3 custom ideas specifically for {{company}} that I would love to share.\n\nDo you have 10 minutes open tomorrow afternoon?\n\nCheers,\n{{owner}}'),
        ('t3', 'LinkedIn Connection & Soft Pitch', 'LinkedIn', '', 'Hi {{first_name}}, love what you are building at {{company}}! We work with high-growth teams to supercharge their outbound pipeline. Would love to connect and exchange notes.\n\n- {{owner}}'),
        ('t4', 'WhatsApp Quick Ping', 'WhatsApp', '', 'Hi {{first_name}}! This is {{owner}} from Sama Outreach. Just sent an email regarding our discussion on {{company}}\'s growth targets. Let me know when you have 5 mins for a quick sync!')
    ]
    conn.executemany("INSERT INTO templates (id, name, channel, subject, body) VALUES (?, ?, ?, ?, ?)", templates)
