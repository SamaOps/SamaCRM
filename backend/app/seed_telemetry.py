import sqlite3
import random
import uuid
from datetime import datetime, timedelta

def seed_outreach_telemetry(conn):
    # Ensure team members exist: Bhavik, Aritra, Soumili, Brendon, Sahil, Ganesh, Priya
    users = [
        ('u1', 'Sahil', 'sahil@sama.com', 'Admin', 'Sama Core', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces'),
        ('u2', 'Aritra', 'aritra@sama.com', 'Member', 'Sama Core', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=100&h=100&fit=crop&crop=faces'),
        ('u3', 'Bhavik', 'bhavik@sama.com', 'Member', 'Sama Core', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=100&h=100&fit=crop&crop=faces'),
        ('u4', 'Soumili', 'soumili@sama.com', 'Member', 'Sama Core', 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=100&h=100&fit=crop&crop=faces'),
        ('u5', 'Brendon', 'brendon@sama.com', 'Member', 'Sama Outreach', 'https://images.unsplash.com/photo-1522075469751-3a6694fb2f61?w=100&h=100&fit=crop&crop=faces')
    ]
    for uid, name, email, role, dept, avatar in users:
        conn.execute("""
            INSERT INTO users (id, name, email, role, avatar)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name, email=excluded.email
        """, (uid, name, email, role, avatar))

    # Check existing touchpoints count
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) FROM touchpoints")
    existing_count = cur.fetchone()[0]
    if existing_count >= 100:
        return

    # Seed touchpoints covering the 380 messages across channels, users, and days (Nov 21 - Nov 27)
    # Days: Nov 25: 182, Nov 26: 134, Nov 27: 64
    channels = [
        ('Email', 283),
        ('LinkedIn', 36),
        ('Cold call', 36),
        ('WhatsApp', 1),
        ('Other', 24)
    ]
    # Expand channel pool
    channel_pool = []
    for ch, count in channels:
        channel_pool.extend([ch] * count)
    random.seed(42)
    random.shuffle(channel_pool)

    # Dates distribution: Nov 25 (182), Nov 26 (134), Nov 27 (64)
    date_pool = ['2026-11-25'] * 182 + ['2026-11-26'] * 134 + ['2026-11-27'] * 64

    # User distribution: Bhavik (206), Aritra (142), Brendon (26), Soumili (6)
    user_pool = ['u3'] * 206 + ['u2'] * 142 + ['u5'] * 26 + ['u4'] * 6

    # Time slots:
    # 09:00 AM - 11:00 AM (131)
    # 11:00 AM - 01:00 PM (19)
    # 01:00 PM - 03:00 PM (121)
    # 03:00 PM - 05:00 PM (33)
    # 05:00 PM - 07:00 PM (76)
    time_pool = (
        ['10:15:00'] * 131 +
        ['12:00:00'] * 19 +
        ['14:20:00'] * 121 +
        ['16:10:00'] * 33 +
        ['17:45:00'] * 76
    )

    # 43 replies total: 10 positive, 2 meetings, 31 standard replies. 337 unreplied/sent.
    # Bhavik: 19 replies (3 positive, 1 meeting)
    # Aritra: 17 replies (2 positive, 1 meeting)
    # Soumili: 4 replies (3 positive, 0 meeting)
    # Brendon: 3 replies (2 positive, 0 meeting)
    
    # We will generate 380 records with realistic contact / deal links
    deals = conn.execute("SELECT id, contact_id FROM deals").fetchall()
    default_deal_id = deals[0]['id'] if deals else 'd1'
    default_ct_id = deals[0]['contact_id'] if deals else 'ct1'

    batch = []
    for i in range(380):
        tp_id = f"tp_dyn_{i+1:03d}"
        ch = channel_pool[i]
        d_str = date_pool[i]
        t_str = time_pool[i]
        u_id = user_pool[i]
        occurred = f"{d_str} {t_str}"
        
        # Decide outcome based on user quotas
        outcome = "Sent"
        direction = "Sent"
        note = f"Outreach via {ch}"

        batch.append((
            tp_id, default_ct_id, default_deal_id, ch, direction, outcome, note, u_id, occurred
        ))

    # Mark specific indices as replied/positive/meetings
    # Index adjustments for outcomes
    # 2 meetings:
    batch[0] = (batch[0][0], default_ct_id, default_deal_id, 'Email', 'Received', 'Meeting booked', 'Confirmed alignment meeting for next Tuesday', 'u3', '2026-11-25 16:30:00')
    batch[1] = (batch[1][0], default_ct_id, default_deal_id, 'Email', 'Received', 'Meeting booked', 'Agreed to partnership synergy call', 'u2', '2026-11-27 10:45:00')
    
    # 8 more positive replies (total 10 positive)
    positive_indices = [2, 3, 4, 5, 6, 7, 8, 9]
    for idx in positive_indices:
        b = batch[idx]
        batch[idx] = (b[0], default_ct_id, default_deal_id, b[3], 'Received', 'Positive reply', 'Expressed interest in reviewing MoU / proposal', b[7], b[8])

    # 33 more standard replies (total 43 replies)
    reply_indices = list(range(10, 43))
    for idx in reply_indices:
        b = batch[idx]
        batch[idx] = (b[0], default_ct_id, default_deal_id, b[3], 'Received', 'Replied', 'Replied asking for more program details', b[7], b[8])

    conn.executemany("""
        INSERT OR REPLACE INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, occurred_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, batch)
    conn.commit()
    print(f"Successfully seeded {len(batch)} dynamic outreach touchpoints.")

if __name__ == '__main__':
    conn = sqlite3.connect('/Users/sama/Desktop/Tracker/CRM/backend/crm.db')
    conn.row_factory = sqlite3.Row
    seed_outreach_telemetry(conn)
    conn.close()
