#!/usr/bin/env python3
"""Validate server/data/questions.json: schema, balance, and independent answer checks.

Run:  python3 server/data/validate_questions.py
Exit code 0 = all checks passed.
"""
import json, re, sys, collections, pathlib

PATH = pathlib.Path(__file__).with_name("questions.json")
data = json.loads(PATH.read_text(encoding="utf-8"))
errors = []

def err(msg):
    errors.append(msg)

# ---------- schema ----------
assert set(data.keys()) == {"categories", "questions"}, data.keys()
slugs = [c["slug"] for c in data["categories"]]
assert len(slugs) == len(set(slugs)), "duplicate slugs"
for c in data["categories"]:
    for k in ("name", "slug", "description"):
        if not isinstance(c.get(k), str) or not c[k].strip():
            err(f"category {c} missing {k}")
    if not re.fullmatch(r"[a-z0-9-]+", c["slug"]):
        err(f"bad slug {c['slug']}")

qs = data["questions"]
prompts = set()
for i, q in enumerate(qs):
    where = f"q[{i}] ({q.get('prompt','')[:40]!r})"
    required = {"category", "prompt", "options", "correctIndex", "explanation", "difficulty"}
    missing = required - set(q)
    if missing:
        err(f"{where}: missing {missing}")
    extra = set(q) - required - {"timeLimitMs"}
    if extra:
        err(f"{where}: unexpected keys {extra}")
    if q["category"] not in slugs:
        err(f"{where}: unknown category {q['category']}")
    if not isinstance(q["options"], list) or len(q["options"]) != 4:
        err(f"{where}: must have exactly 4 options")
    if any((not isinstance(o, str)) or not o.strip() for o in q["options"]):
        err(f"{where}: empty/non-string option")
    if len(set(o.strip().lower() for o in q["options"])) != 4:
        err(f"{where}: duplicate options")
    ci = q["correctIndex"]
    if not (isinstance(ci, int) and not isinstance(ci, bool) and 0 <= ci <= 3):
        err(f"{where}: correctIndex out of range: {ci}")
    if q["difficulty"] not in ("easy", "medium", "hard"):
        err(f"{where}: bad difficulty {q['difficulty']}")
    if not q["explanation"].strip() or len(q["explanation"]) < 20:
        err(f"{where}: explanation too short")
    if not q["prompt"].strip().endswith("?") and "?" not in q["prompt"]:
        err(f"{where}: prompt is not a question")
    key = q["prompt"].strip().lower()
    if key in prompts:
        err(f"{where}: duplicate prompt")
    prompts.add(key)
    tl = q.get("timeLimitMs", 15000)
    if not (isinstance(tl, int) and 5000 <= tl <= 60000):
        err(f"{where}: timeLimitMs out of contract range: {tl}")

# ---------- balance ----------
per_cat = collections.Counter(q["category"] for q in qs)
per_cat_diff = collections.Counter((q["category"], q["difficulty"]) for q in qs)
per_idx = collections.Counter(q["correctIndex"] for q in qs)
per_cat_idx = collections.Counter((q["category"], q["correctIndex"]) for q in qs)
if len(qs) != 45:
    err(f"expected 45 questions, got {len(qs)}")
for s in slugs:
    if per_cat[s] != 15:
        err(f"category {s} has {per_cat[s]} questions, expected 15")
    for d in ("easy", "medium", "hard"):
        if per_cat_diff[(s, d)] != 5:
            err(f"category {s}/{d} has {per_cat_diff[(s,d)]}, expected 5")
for idx in range(4):
    if per_idx[idx] < 9:  # no answer position may be starved (>= 20%)
        err(f"correctIndex {idx} used only {per_idx[idx]} times")

# ---------- independent answer checks ----------
# Each entry: (prompt substring, expected correct option text), answer recomputed here.
from fractions import Fraction as F
def pct(p, n): return p / 100 * n
checks = {
    # technical
    "Which HTTP status code indicates": "404",
    "Last-In, First-Out": "Stack",
    "create a hyperlink": "<a>",
    "What does CSS stand for": "Cascading Style Sheets",
    "git clone": "Creates a local copy of a remote repository",
    "binary search": "O(log n)",
    '`"5" + 3`': '"53"',
    "map(x => x * 2)": "[2, 4, 6]",
    "HTTPS use by default": "443",
    "strict equality": "Both value and type, without performing type coercion",
    "binary number 1011": str(int("1011", 2)),
    "hexadecimal representation of the decimal number 255": "0x" + format(255, "X"),
    "JSON Web Token": "Header, payload, and signature",
    "quicksort": "O(n^2)",
    "0.1 + 0.2 === 0.3": str(0.1 + 0.2 == 0.3).lower(),
    # aptitude
    "What is 15% of 200": str(int(pct(15, 200))),
    "120 km in 2 hours": f"{120 // 2} km/h",
    "average (arithmetic mean) of 4, 8, 15 and 21": str((4 + 8 + 15 + 21) // 4),
    "pen costs $12": f"${12 + 3 * 12}",
    "sequence 3, 6, 12, 24": str(24 * 2),
    "buys an item for $80 and sells it for $100": f"{int((100 - 80) / 80 * 100)}%",
    "ratio of boys to girls is 3 : 2": str(40 * 2 // 5),
    "simple interest": f"${int(5000 * 0.06 * 3)}",
    "A can complete a task in 10 days": str(1 / (F(1, 10) + F(1, 15))),
    "increased by 20%, the result is 72": str(int(round(72 / 1.2))),
    "first 60 km at 30 km/h": f"{int(120 / (60 / 30 + 60 / 60))} km/h",
    "compound interest": f"${int(round(1000 * 1.1 ** 2 - 1000))}",
    "average age of 5 people is 20": str(6 * 22 - 5 * 20),
    "ratio 5 : 7 and their sum is 96": str(96 // 12 * 7),
    "Pipe A can fill": f"{1 / (F(1, 6) - F(1, 9))} hours",
    # logical
    "All cats are mammals": "All cats are animals",
    "odd one out: Triangle": "Circle",
    "series A, C, E, G": chr(ord("G") + 2),
    "facing north": ["North", "East", "South", "West"][(0 + 2) % 4],
    "If today is Monday": ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][10 % 7],
    "CAT is written as DBU": "".join(chr(ord(c) + 1) for c in "DOG"),
    "Five friends P, Q, R, S and T": "S",
    "sequence 2, 3, 5, 7, 11": "13",
    "race between four friends": "Esha",
    "my mother's only daughter": "Son",
    "knight, who always tells the truth": "Alex is a knave and Bo is a knight",
    "Three closed boxes": "A mix of apples and oranges",
    "ROAD is written as URDG": "".join(chr((ord(c) - 65 + 3) % 26 + 65) for c in "GATE"),
    "18 play football, 15 play cricket": str(18 + 15 - (30 - 5)),
    "3, 7, 15, 31": str(31 * 2 + 1),
}
# brute-force checks for the puzzles
import itertools
# seating: seats 1..5, R=3, P=2, T=5, Q not adjacent to R
sols = []
for perm in itertools.permutations("PQRST"):
    pos = {p: i + 1 for i, p in enumerate(perm)}
    if pos["R"] == 3 and pos["P"] == 2 and pos["T"] == 5 and abs(pos["Q"] - 3) != 1:
        sols.append(perm[3])
assert sols == ["S"], sols
# knights/knaves
kk = []
for alex, bo in itertools.product([True, False], repeat=2):  # True = knight
    stmt = (not alex) and (not bo)
    if alex == stmt:  # knight says true, knave says false
        kk.append((alex, bo))
assert kk == [(False, True)], kk
# ROAD->URDG sanity
assert "".join(chr((ord(c) - 65 + 3) % 26 + 65) for c in "ROAD") == "URDG"
# race ordering
orders = [p for p in itertools.permutations(["Dev", "Esha", "Farhan", "Gita"])
          if p.index("Dev") < p.index("Esha") and p.index("Farhan") < p.index("Dev") and p.index("Gita") < p.index("Farhan")]
assert orders == [("Gita", "Farhan", "Dev", "Esha")], orders
# boxes puzzle: all derangements of labels; filter by the draw
contents = ["A", "O", "M"]
valid = []
for assign in itertools.permutations(contents):  # assign[i] = contents of box labelled labels[i]
    labels = ["A", "O", "M"]
    if any(a == l for a, l in zip(assign, labels)):
        continue
    if assign[2] != "A":  # drew an apple from the box labelled Mixed -> must be apples-only (can't be M)
        continue
    valid.append(assign)
assert valid == [("O", "M", "A")], valid  # box labelled Oranges holds the Mix

matched = 0
for q in qs:
    for needle, expected in checks.items():
        if needle in q["prompt"]:
            matched += 1
            actual = q["options"][q["correctIndex"]]
            if actual != expected:
                err(f"ANSWER MISMATCH {q['prompt'][:50]!r}: marked {actual!r}, recomputed {expected!r}")
            # also make sure no other option equals the expected answer
            if q["options"].count(expected) != 1:
                err(f"{q['prompt'][:50]!r}: expected answer appears {q['options'].count(expected)} times")
            break
    else:
        err(f"no independent check for {q['prompt'][:60]!r}")
if matched != len(qs):
    err(f"only {matched}/{len(qs)} questions have independent checks")

# ---------- report ----------
print(f"questions: {len(qs)}  categories: {slugs}")
print("per category:", dict(per_cat))
print("per category/difficulty:", {f'{c}/{d}': n for (c, d), n in sorted(per_cat_diff.items())})
print("correctIndex distribution:", dict(sorted(per_idx.items())))
print("per category correctIndex:", {f'{c}#{i}': n for (c, i), n in sorted(per_cat_idx.items())})
print("timeLimitMs values:", dict(collections.Counter(q.get("timeLimitMs") for q in qs)))
if errors:
    print("\nERRORS:")
    for e in errors:
        print(" -", e)
    sys.exit(1)
print("\nALL CHECKS PASSED")
