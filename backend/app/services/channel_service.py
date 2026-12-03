"""
How a partner was reached (Email, Call, LinkedIn, Referral...).

The sheets record this in different shapes: "Email + call", "Email + Call", and on older imported
contacts "Google Sheet (LinkedIn)" / "Outreach sheet (Email)", where the first part only says
where the row came from. Reports need the channel itself, so values are split into single
channels and spelled the way they are in Settings → Lists → Channel.
"""
import re
from typing import Iterable, List, Optional

from . import lookup_service as lk

# Wording seen in the sheets that means one of the standard channels
_ALIASES = {
    "phone": "Call", "phone call": "Call", "calls": "Call", "cold call": "Call", "call": "Call",
    "mail": "Email", "e-mail": "Email", "emails": "Email", "cold email": "Email",
    "linked in": "LinkedIn", "linkedin message": "LinkedIn", "linkedin dm": "LinkedIn",
    "whats app": "WhatsApp", "intro": "Referral", "introduction": "Referral", "referred": "Referral",
    "conference": "Event", "inbound enquiry": "Inbound", "website": "Inbound",
}
# Words that describe where a row was kept, not how anyone was contacted
_NOT_A_CHANNEL = {"tracker", "google sheet", "outreach sheet", "sheet", "outreach", "import", "crm", "manual", "other", "-", "n/a", "na"}
_WRAPPER = re.compile(r"^\s*(?:google\s*sheets?|outreach\s*sheet|tracker|sheet import)\s*\((.*)\)\s*$", re.I)
_SPLIT = re.compile(r"\s*(?:\+|/|,|&|;|\band\b)\s*", re.I)


def channel_vocabulary(conn) -> List[str]:
    """Single channels from Settings (combined entries like 'Email + call' are split)."""
    out: List[str] = []
    for v in lk.values(conn, "channel"):
        for part in _SPLIT.split(v):
            part = part.strip()
            if part and part.lower() not in [o.lower() for o in out]:
                out.append(part)
    return out


def split_channels(raw: Optional[str], vocabulary: Iterable[str]) -> List[str]:
    if not raw:
        return []
    text = str(raw).strip()
    m = _WRAPPER.match(text)
    if m:
        text = m.group(1)
    vocab = {v.lower(): v for v in vocabulary}
    found: List[str] = []
    for part in _SPLIT.split(text):
        key = part.strip().lower()
        if not key or key in _NOT_A_CHANNEL:
            continue
        name = vocab.get(key)
        if not name:
            alias = _ALIASES.get(key)
            name = vocab.get(alias.lower(), alias) if alias else None
        if not name:
            name = next((v for k, v in vocab.items() if key.startswith(k)), None)
        if not name:
            name = part.strip()[:1].upper() + part.strip()[1:]
        if name not in found:
            found.append(name)
    return found


def canonical_label(raw: Optional[str], vocabulary: Iterable[str]) -> Optional[str]:
    """'email + Call' -> 'Email + Call' (as one value, for storing on a record)."""
    parts = split_channels(raw, vocabulary)
    return " + ".join(parts) if parts else None


def canonical_for_record(conn, raw: Optional[str], _lists=None) -> Optional[str]:
    """The value to store on a partnership: the matching entry from Settings → Lists → Channel when
    there is one (so the record's dropdown shows it), otherwise the channels joined with ' + '.
    _lists: (vocabulary, channel values) when converting many records at once."""
    vocab, values = _lists or (channel_vocabulary(conn), lk.values(conn, "channel"))
    parts = split_channels(raw, vocab)
    if not parts:
        return None
    for v in values:
        if [p.lower() for p in split_channels(v, vocab)] == [p.lower() for p in parts]:
            return v
    return " + ".join(parts)
