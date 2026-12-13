"""Built-in domain preset documents and evaluation ground-truth suite.

Keeping domain fixtures and benchmark ground truth in Python ensures the
frontend stays purely presentational and all evaluation assertions are
verified consistently by the backend engine.
"""

from typing import Dict, List

PRESETS: Dict[str, Dict[str, str]] = {
    "university": {
        "label": "1. University Policy",
        "text": (
            "B.Tech CSE is a Undergraduate Programme.\n"
            "Undergraduate Programme requires 160 Credits.\n"
            "AID201A is a Core AI Course.\n"
            "Core AI Course requires Data Structures.\n"
            "Data Structures requires Programming Fundamentals.\n"
            "Final Exam requires 75% Attendance.\n"
            "Dean's List requires 9.0 CGPA.\n"
            "Assignment 1 belongs to AID201A.\n"
            "Assignment 1 has 15 Marks.\n"
            "Ramaiah University grants B.Tech CSE.\n"
            "IF Attendance is below 75% THEN Student is Detained.\n"
            "IF Student is Detained THEN Final Exam is Blocked.\n"
            "IF CGPA is above 9.0 THEN Student qualifies for Dean's List."
        ),
    },
    "solar": {
        "label": "2. Solar System",
        "text": (
            "Earth is a Terrestrial Planet.\n"
            "Mars is a Terrestrial Planet.\n"
            "Terrestrial Planet is a Planet.\n"
            "Planet orbits Sun.\n"
            "Moon orbits Earth.\n"
            "Europa orbits Jupiter.\n"
            "Jupiter is a Gas Giant.\n"
            "Gas Giant is a Planet.\n"
            "Sun is a G-Type Star.\n"
            "Earth has Liquid Water.\n"
            "IF Planet has Liquid Water THEN Planet supports Life.\n"
            "IF Planet is a Gas Giant THEN Planet has Ring System."
        ),
    },
    "corporate": {
        "label": "3. Corporate HR",
        "text": (
            "Junior Engineer reports to Tech Lead.\n"
            "Tech Lead reports to Engineering Manager.\n"
            "Engineering Manager reports to CTO.\n"
            "Admin Access requires Level 3 Clearance.\n"
            "Production Database requires Admin Access.\n"
            "Level 3 Clearance requires Background Check.\n"
            "Annual Leave has 24 Days.\n"
            "HR Policy approved by VP People.\n"
            "IF Employee misses Security Audit THEN Access is Revoked.\n"
            "IF Access is Revoked THEN VPN is Disabled.\n"
            "IF Role is CTO THEN Role has Level 3 Clearance."
        ),
    },
    "course": {
        "label": "4. AI Course Brief",
        "text": (
            "Course Code: AID201A.\n"
            "Course Title: Artificial Intelligence.\n"
            "University: Ramaiah University of Applied Sciences.\n"
            "Department: Computer Science and Engineering.\n"
            "Symbolic QA System accepts Structured Document.\n"
            "Symbolic QA System generates Grounded Answer.\n"
            "Symbolic QA System prohibits NLP and RAG.\n"
            "Knowledge Base contains Fact Triples.\n"
            "Knowledge Base contains Production Rules.\n"
            "Inference Engine requires Knowledge Base.\n"
            "IF System uses NLP or RAG THEN Assignment is Rejected.\n"
            "IF Proof is Missing THEN System triggers Closed-World Rejection."
        ),
    },
}


EVAL_CASES: List[Dict[str, object]] = [
    {
        "id": 1,
        "q": "Is AID201A a Core AI Course?",
        "cat": "Direct Lookup",
        "exp": "Yes",
        "shouldProve": True,
    },
    {
        "id": 2,
        "q": "What does Assignment 1 have?",
        "cat": "Direct Lookup",
        "exp": "15 Marks",
        "shouldProve": True,
    },
    {
        "id": 3,
        "q": "What does B.Tech CSE require?",
        "cat": "Inheritance",
        "exp": "160 Credits",
        "shouldProve": True,
    },
    {
        "id": 4,
        "q": "What does AID201A require?",
        "cat": "Multi-Hop BFS",
        "exp": "Programming Fundamentals",
        "shouldProve": True,
    },
    {
        "id": 5,
        "q": "Tell me about AID201A",
        "cat": "Direct Lookup",
        "exp": "Core AI Course",
        "shouldProve": True,
    },
    {
        "id": 6,
        "q": "What happens if Attendance is below 75%?",
        "cat": "Modus Ponens",
        "exp": "Final Exam is Blocked",
        "shouldProve": True,
    },
    {
        "id": 7,
        "q": "What happens if CGPA is above 9.0?",
        "cat": "Modus Ponens",
        "exp": "Dean's List",
        "shouldProve": True,
    },
    {
        "id": 8,
        "q": "Does Ramaiah University offer Astrophysics?",
        "cat": "Closed-World",
        "exp": "Insufficient Knowledge",
        "shouldProve": False,
    },
    {
        "id": 9,
        "q": "Is AID201A a Medical Course?",
        "cat": "Closed-World",
        "exp": "Insufficient Knowledge",
        "shouldProve": False,
    },
]
