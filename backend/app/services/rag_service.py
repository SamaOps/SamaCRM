import json
import re
import uuid
from datetime import date, timedelta
from typing import Dict, Any, List
from ..database import get_db
from .gemini_service import gemini_service

class RAGService:
    def retrieve_context(self, query: str, context_record_id: str = None) -> Dict[str, Any]:
        with get_db() as conn:
            # Look up recent or matching outreach initiatives
            deals = conn.execute("""
                SELECT d.id, d.title, d.donation_type, d.amount, d.currency, d.probability, d.closing_date,
                       s.name as stage_name, s.stage_type, c.name as company_name,
                       ct.first_name || ' ' || ct.last_name as contact_name
                FROM deals d
                LEFT JOIN stages s ON d.stage_id = s.id
                LEFT JOIN companies c ON d.company_id = c.id
                LEFT JOIN contacts ct ON d.contact_id = ct.id
                ORDER BY d.created_at DESC LIMIT 25
            """).fetchall()

            # Look up recent touches
            touches = conn.execute("""
                SELECT tp.channel, tp.direction, tp.outcome, tp.note, tp.occurred_at,
                       ct.first_name || ' ' || ct.last_name as contact_name
                FROM touchpoints tp
                LEFT JOIN contacts ct ON tp.contact_id = ct.id
                ORDER BY tp.occurred_at DESC LIMIT 10
            """).fetchall()

            # Look up overdue / open tasks
            tasks = conn.execute("""
                SELECT id, subject, due_at, priority, status
                FROM tasks
                WHERE status != 'Completed'
                ORDER BY due_at ASC LIMIT 8
            """).fetchall()

            # Specific record focus if provided
            record_focus = None
            if context_record_id:
                d = conn.execute("SELECT * FROM deals WHERE id = ?", (context_record_id,)).fetchone()
                if d:
                    record_focus = {"type": "deal", "data": dict(d)}
                else:
                    ct = conn.execute("SELECT * FROM contacts WHERE id = ?", (context_record_id,)).fetchone()
                    if ct:
                        record_focus = {"type": "contact", "data": dict(ct)}

        return {
            "deals": [dict(r) for r in deals],
            "recent_touchpoints": [dict(r) for r in touches],
            "open_tasks": [dict(r) for r in tasks],
            "record_focus": record_focus
        }

    def chat_with_crm(self, query: str, context_record_id: str = None, user_id: str = "u1") -> Dict[str, Any]:
        crm_data = self.retrieve_context(query, context_record_id)
        
        system_instruction = (
            "You are Sama CRM's AI Copilot for an NGO / Social Impact partnerships team. "
            "You have real-time RAG access to our CSR outreach, NGO implementation partners, grant fellowships, "
            "contribution types (CSR Funds, Laptops & Hardware Devices, Both), ongoing conversation touchpoints synced from SamaTracker, and follow-up tasks. "
            "Use NGO-focused language (initiatives, partner organizations, donations/contributions, onboarded partners). "
            "Respond concisely, professionally, and insightfully with specific numbers, partner names, and dates from the context. "
            "If the user instructs you to perform a CRM action (such as creating a task, moving an initiative stage, or logging a touchpoint), "
            "include a JSON action payload at the very end of your response in this exact format:\n"
            "```action\n"
            "{\"action\": \"create_task\", \"params\": {\"subject\": \"...\", \"due_at\": \"YYYY-MM-DD\", \"priority\": \"High\"}}\n"
            "```\n"
            "Supported actions: create_task, update_stage, log_touchpoint."
        )

        prompt = f"""
=== LIVE CRM GROUNDING CONTEXT ===
{json.dumps(crm_data, indent=2, default=str)}

=== USER INQUIRY / COMMAND ===
{query}
"""
        raw_response = gemini_service.generate_content(prompt, system_instruction)
        
        # Parse and execute any agentic actions
        executed_action = None
        action_match = re.search(r"```action\s*([\s\S]*?)\s*```", raw_response)
        if action_match:
            try:
                action_data = json.loads(action_match.group(1))
                executed_action = self._execute_agent_action(action_data, user_id)
            except Exception as e:
                executed_action = {"status": "failed", "error": str(e)}

        clean_text = re.sub(r"```action[\s\S]*?```", "", raw_response).strip()

        return {
            "answer": clean_text,
            "executed_action": executed_action,
            "model": "Gemini 3.8 Flash (RAG Grounded)"
        }

    def _execute_agent_action(self, action_data: Dict[str, Any], user_id: str) -> Dict[str, Any]:
        action = action_data.get("action")
        params = action_data.get("params", {})

        with get_db() as conn:
            if action == "create_task":
                task_id = f"tsk_{uuid.uuid4().hex[:8]}"
                default_due = (date.today() + timedelta(days=2)).isoformat()
                conn.execute("""
                    INSERT INTO tasks (id, subject, due_at, priority, status, owner_id)
                    VALUES (?, ?, ?, ?, 'Pending', ?)
                """, (task_id, params.get("subject", "AI Generated Task"), params.get("due_at", default_due), params.get("priority", "Medium"), user_id))
                return {"status": "success", "action": "create_task", "task_id": task_id, "subject": params.get("subject")}

            elif action == "update_stage":
                conn.execute("UPDATE deals SET stage_id = ? WHERE id = ?", (params.get("stage_id"), params.get("deal_id")))
                return {"status": "success", "action": "update_stage", "deal_id": params.get("deal_id")}

            elif action == "log_touchpoint":
                tp_id = f"tp_{uuid.uuid4().hex[:8]}"
                conn.execute("""
                    INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id)
                    VALUES (?, ?, ?, ?, 'Sent', ?, ?, ?)
                """, (tp_id, params.get("contact_id"), params.get("deal_id"), params.get("channel", "Email"), params.get("outcome", "Replied"), params.get("note", "Logged via AI"), user_id))
                return {"status": "success", "action": "log_touchpoint", "touchpoint_id": tp_id}

        return {"status": "unknown_action"}

rag_service = RAGService()
