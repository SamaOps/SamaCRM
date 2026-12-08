import json

def populate_seed_data(conn):
    # 1. Users - Seeded with the 9 authorized Sama team members
    users = [
        ('u_ganesh', 'Ganesh Pawar', 'ganesh@thesama.in', 'Admin', None),
        ('u_brendon', 'Brendon Fernandes', 'brendon@thesama.in', 'Admin', None),
        ('u_aritra', 'Aritro', 'aritra@thesama.in', 'Admin', None),
        ('u_manisha', 'Manisha', 'manisha@thesama.in', 'Admin', None),
        ('u_sahil', 'Sahil', 'sahil@thesama.in', 'Admin', None),
        ('u_chelsy', 'Chelsy', 'chelsy@thesama.in', 'Member', None),
        ('u_soumili', 'Soumili', 'soumili@thesama.in', 'Member', None),
        ('u_shweta', 'Shweta', 'shweta@thesama.in', 'Member', None),
        ('u_bhavik', 'Bhavik', 'bhavik@thesama.in', 'Member', None),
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
        ('corporate', 'Corporate Outreach', 'CSR funds, laptop/device donations and employee volunteering', 1),
        ('ngo', 'NGO Implementation Partners', 'Grassroots co-delivery partners, community organisations and MoUs', 0),
        ('grants', 'Grants / Fundraising / Fellowships', 'Foundations, institutional grant cycles and fellowship applications', 0),
    ]
    conn.executemany("INSERT OR IGNORE INTO pipelines (id, name, description, is_default) VALUES (?, ?, ?, ?)", pipelines)

    # 3. Stages are created by migrations.run_migrations() from constants.STAGE_DEFS
    #    (one source of truth for SQLite and Supabase).

    # 4. Programmes: none by default; the team adds them in Settings
    # Products / programs are created by the team as needed

    # 5. Templates (Outreach communication templates for team)
    templates = [
        ('t1', 'Corporate CSR - Partnership & Hardware Outreach', 'Email', 'Partnering with Sama on Digital Literacy & Hardware Support for {{company}}', 'Hi {{first_name}},\n\nI came across {{company}}’s inspiring social development initiatives. At Sama, we mobilize digital literacy and hardware drives (laptops, learning pods) for underserved youth.\n\nWe would love to explore a CSR partnership or hardware donation drive with {{company}}.\n\nWould you be open to a 15-minute alignment call next week?\n\nWarm regards,\n{{owner}}'),
        ('t2', 'NGO Partner - MoU & Collaboration Inquiry', 'Email', 'Collaboration with {{company}} on Grassroots Outreach & Implementation', 'Dear {{first_name}},\n\nWe admire {{company}}’s grassroots work in community welfare. Sama is looking to collaborate with credible implementation partners to expand our on-ground outreach.\n\nWe would love to discuss co-deployment and formalizing an MoU for the upcoming quarter.\n\nCould we connect this week?\n\nBest regards,\n{{owner}}'),
        ('t3', 'Grant & Fellowship - Concept Note Follow-up', 'Email', 'Concept Note Submission: Sama Impact Initiatives & Grant Cycle', 'Dear {{first_name}},\n\nThank you for reviewing our concept note for the upcoming fellowship and outreach cycle. We have attached our audited impact reports and program roadmap.\n\nPlease let us know if any additional due diligence documents are required.\n\nRespectfully,\n{{owner}}')
    ]
    conn.executemany("INSERT OR IGNORE INTO templates (id, name, channel, subject, body) VALUES (?, ?, ?, ?, ?)", templates)

