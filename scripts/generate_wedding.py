"""
Generates a realistic 400-guest Indian wedding dataset matching AWS Winterhack.docx:
- 40m x 30m hall with Food Buffet, Mandap/Stage, DJ/Speakers, Exit/Washroom
- 50 tables x 8 seats = 400 seats
- ~38 elderly/grandparents, ~62 couples, ~28 parent-kid groups (kids <= 10)
- 1 oversized joint family of 10 guests (triggers automatic sub-block splitting!)
- Hard/Extreme 2009 uncle grudges, soft awkwardness (Bua ji vs Sharma Aunty), best friends
Outputs:
  sample-data/wedding_400_guests.json
  sample-data/wedding_400_guests.csv
"""

import csv
import json
import math
import random
from pathlib import Path

SEED = 2026
rng = random.Random(SEED)

FAMILIES = [
    ("Sharma_Core", "groom"),
    ("Sharma_Nagpur", "groom"),
    ("Joshi_Pune", "groom"),
    ("Kulkarni_Friends", "groom"),
    ("Verma_Core", "bride"),
    ("Verma_Delhi", "bride"),
    ("Patel_Cousins", "bride"),
    ("Mehta_College", "bride"),
    ("Deshmukh_Neighbors", "both"),
    ("Gupta_Office", "both"),
]

FIRST_NAMES_M = [
    "Ramesh", "Suresh", "Rajesh", "Mahesh", "Rohan", "Aarav", "Vikram", "Arjun",
    "Anil", "Sunil", "Nitin", "Amit", "Sumit", "Karan", "Dev", "Pranav",
    "Harsh", "Siddharth", "Mohit", "Gaurav", "Vijay", "Sanjay", "Ajay", "Deepak",
]
FIRST_NAMES_F = [
    "Priya", "Sunita", "Anita", "Kavita", "Meera", "Neha", "Sneha", "Ananya",
    "Ritu", "Pooja", "Geeta", "Seema", "Rekha", "Sonal", "Komal", "Divya",
    "Radha", "Nisha", "Aarti", "Shweta", "Kiran", "Varsha", "Pallavi", "Bhavna",
]
SURNAMES = ["Sharma", "Verma", "Joshi", "Patel", "Kulkarni", "Deshmukh", "Mehta", "Gupta", "Tiwari", "Nair"]


def build_hall() -> dict:
    zones = {
        "food": {"x": 38, "y": 15},
        "stage": {"x": 20, "y": 2},
        "dj": {"x": 4, "y": 5},
        "exit": {"x": 38, "y": 28},
    }
    tables = []
    idx = 1
    # 10 columns x 5 rows = 50 tables across 40m x 30m hall
    for row in range(5):
        y = 7.0 + row * 4.8
        for col in range(10):
            x = 3.5 + col * 3.65
            d_food = math.hypot(x - zones["food"]["x"], y - zones["food"]["y"])
            d_dj = math.hypot(x - zones["dj"]["x"], y - zones["dj"]["y"])
            d_exit = math.hypot(x - zones["exit"]["x"], y - zones["exit"]["y"])
            tags = []
            if d_food <= 12.5:
                tags.append("near_food")
            if d_dj >= 18.0:
                tags.append("quiet")
            if d_dj <= 11.0:
                tags.append("near_dj")
                tags.append("young_vibe")
            if d_exit <= 15.0 or row == 4:
                tags.append("easy_exit")
                tags.append("ground")
            tables.append({
                "id": f"T{idx}",
                "x": round(x, 2),
                "y": round(y, 2),
                "capacity": 8,
                "tags": tags,
            })
            idx += 1
    return {"hall": {"width": 40, "height": 30}, "zones": zones, "tables": tables}


def build_dataset() -> dict:
    hall = build_hall()
    guests = []
    relationships = []
    gid = 1

    def next_id() -> str:
        nonlocal gid
        s = f"G{gid:03d}"
        gid += 1
        return s

    def pick_name(gender: str, family: str) -> str:
        fn = rng.choice(FIRST_NAMES_M if gender == "M" else FIRST_NAMES_F)
        sn = family.split("_")[0] if rng.random() < 0.7 else rng.choice(SURNAMES)
        return f"{fn} {sn}"

    # 1. Seed memorable signature characters referenced in AWS Winterhack.docx
    uncle_ramesh = next_id()
    uncle_suresh = next_id()
    dadi_ji = next_id()
    dada_ji = next_id()
    bua_ji = next_id()
    sharma_aunty = next_id()
    priya = next_id()
    rohit = next_id()
    aarav = next_id()

    guests.extend([
        {"id": uncle_ramesh, "name": "Uncle Ramesh", "ageGroup": "adult", "age": 56, "side": "groom", "familyGroup": "Sharma_Core", "needs": [], "coupleWith": None, "mustSitWith": None},
        {"id": uncle_suresh, "name": "Uncle Suresh", "ageGroup": "adult", "age": 58, "side": "groom", "familyGroup": "Sharma_Nagpur", "needs": [], "coupleWith": None, "mustSitWith": None},
        {"id": dadi_ji, "name": "Dadi Ji", "ageGroup": "elderly", "age": 78, "side": "groom", "familyGroup": "Sharma_Core", "needs": ["near_food", "quiet", "easy_exit"], "coupleWith": dada_ji, "mustSitWith": None},
        {"id": dada_ji, "name": "Dada Ji", "ageGroup": "elderly", "age": 81, "side": "groom", "familyGroup": "Sharma_Core", "needs": ["near_food", "quiet", "wheelchair"], "coupleWith": dadi_ji, "mustSitWith": None},
        {"id": bua_ji, "name": "Bua Ji", "ageGroup": "adult", "age": 54, "side": "groom", "familyGroup": "Joshi_Pune", "needs": [], "coupleWith": None, "mustSitWith": None},
        {"id": sharma_aunty, "name": "Sharma Aunty", "ageGroup": "adult", "age": 52, "side": "bride", "familyGroup": "Verma_Delhi", "needs": [], "coupleWith": None, "mustSitWith": None},
        {"id": priya, "name": "Priya Verma", "ageGroup": "adult", "age": 32, "side": "bride", "familyGroup": "Verma_Core", "needs": [], "coupleWith": rohit, "mustSitWith": None},
        {"id": rohit, "name": "Rohit Verma", "ageGroup": "adult", "age": 34, "side": "bride", "familyGroup": "Verma_Core", "needs": [], "coupleWith": priya, "mustSitWith": None},
        {"id": aarav, "name": "Aarav (Age 4)", "ageGroup": "kid", "age": 4, "side": "bride", "familyGroup": "Verma_Core", "needs": [], "coupleWith": None, "mustSitWith": priya},
    ])

    relationships.extend([
        {"a": uncle_ramesh, "b": uncle_suresh, "type": "EXTREME_GRUDGE", "note": "2009 property dispute — no eye contact"},
        {"a": bua_ji, "b": sharma_aunty, "type": "SOFT_GRUDGE", "note": "Mild neighborhood awkwardness"},
    ])

    # 2. Create 1 oversized joint family of 10 guests (triggers automatic sub-block splitting!)
    jf_ids = []
    for k in range(10):
        mid = next_id()
        jf_ids.append(mid)
        guests.append({
            "id": mid,
            "name": f"JointFam {pick_name('M' if k % 2 == 0 else 'F', 'Patel_Cousins')}",
            "ageGroup": "adult",
            "age": 28 + k * 2,
            "side": "bride",
            "familyGroup": "Patel_Cousins",
            "needs": [],
            "coupleWith": jf_ids[k - 1] if k > 0 else None,
            "mustSitWith": None,
        })
    for k in range(len(jf_ids) - 1):
        guests_by_id = {g["id"]: g for g in guests}
        guests_by_id[jf_ids[k]]["coupleWith"] = jf_ids[k + 1]

    # 3. Elderly grandparents (~36 more -> 38 total elderly)
    elder_ids = [dadi_ji, dada_ji]
    for i in range(18):
        fam, side = rng.choice(FAMILIES)
        id1, id2 = next_id(), next_id()
        needs = ["near_food", "quiet"]
        if i < 4:
            needs.append("wheelchair")
        guests.append({"id": id1, "name": f"Grandma {pick_name('F', fam)}", "ageGroup": "elderly", "age": rng.randint(68, 84), "side": side, "familyGroup": fam, "needs": needs, "coupleWith": id2, "mustSitWith": None})
        guests.append({"id": id2, "name": f"Grandpa {pick_name('M', fam)}", "ageGroup": "elderly", "age": rng.randint(70, 86), "side": side, "familyGroup": fam, "needs": ["near_food", "quiet"], "coupleWith": id1, "mustSitWith": None})
        elder_ids.extend([id1, id2])

    # 4. Parent + kid families (27 more families -> 28 total parent-kid groups)
    for _ in range(27):
        if len(guests) + 3 > 400:
            break
        fam, side = rng.choice(FAMILIES)
        p1, p2, kid = next_id(), next_id(), next_id()
        k_age = rng.randint(2, 10)
        guests.append({"id": p1, "name": pick_name("F", fam), "ageGroup": "adult", "age": rng.randint(29, 42), "side": side, "familyGroup": fam, "needs": [], "coupleWith": p2, "mustSitWith": None})
        guests.append({"id": p2, "name": pick_name("M", fam), "ageGroup": "adult", "age": rng.randint(30, 44), "side": side, "familyGroup": fam, "needs": [], "coupleWith": p1, "mustSitWith": None})
        guests.append({"id": kid, "name": f"{rng.choice(FIRST_NAMES_M + FIRST_NAMES_F)} (Age {k_age})", "ageGroup": "kid", "age": k_age, "side": side, "familyGroup": fam, "needs": [], "coupleWith": None, "mustSitWith": p1})

    # 5. Additional couples & nuclear family blocks so 400 guests compress to ~160-213 Fevicol blocks
    for _ in range(20):
        if len(guests) + 4 > 400:
            break
        fam, side = rng.choice(FAMILIES)
        p1, p2, k1, k2 = next_id(), next_id(), next_id(), next_id()
        age1, age2 = rng.randint(3, 10), rng.randint(5, 10)
        guests.extend([
            {"id": p1, "name": pick_name("F", fam), "ageGroup": "adult", "age": rng.randint(30, 44), "side": side, "familyGroup": fam, "needs": [], "coupleWith": p2, "mustSitWith": None},
            {"id": p2, "name": pick_name("M", fam), "ageGroup": "adult", "age": rng.randint(32, 46), "side": side, "familyGroup": fam, "needs": [], "coupleWith": p1, "mustSitWith": None},
            {"id": k1, "name": f"{rng.choice(FIRST_NAMES_M + FIRST_NAMES_F)} (Age {age1})", "ageGroup": "kid", "age": age1, "side": side, "familyGroup": fam, "needs": [], "coupleWith": None, "mustSitWith": p1},
            {"id": k2, "name": f"{rng.choice(FIRST_NAMES_M + FIRST_NAMES_F)} (Age {age2})", "ageGroup": "kid", "age": age2, "side": side, "familyGroup": fam, "needs": [], "coupleWith": None, "mustSitWith": p1},
        ])

    for _ in range(44):
        if len(guests) + 2 > 400:
            break
        fam, side = rng.choice(FAMILIES)
        c1, c2 = next_id(), next_id()
        guests.append({"id": c1, "name": pick_name("M", fam), "ageGroup": "adult", "age": rng.randint(25, 58), "side": side, "familyGroup": fam, "needs": [], "coupleWith": c2, "mustSitWith": None})
        guests.append({"id": c2, "name": pick_name("F", fam), "ageGroup": "adult", "age": rng.randint(24, 55), "side": side, "familyGroup": fam, "needs": [], "coupleWith": c1, "mustSitWith": None})

    # 6. Singles / Cousins / College friends until exactly 400 guests
    single_ids = []
    while len(guests) < 400:
        fam, side = rng.choice(FAMILIES)
        sid = next_id()
        gender = rng.choice(["M", "F"])
        guests.append({
            "id": sid,
            "name": pick_name(gender, fam),
            "ageGroup": "adult",
            "age": rng.randint(20, 48),
            "side": side,
            "familyGroup": fam,
            "needs": [],
            "coupleWith": None,
            "mustSitWith": None,
        })
        single_ids.append(sid)

    # 7. Guarantee non-contradictory grudges across distinct Fevicol families
    family_pools = {}
    for g in guests:
        family_pools.setdefault(g["familyGroup"], []).append(g)

    def pick_unrelated_pair():
        for _ in range(50):
            f1, f2 = rng.sample(list(family_pools.keys()), 2)
            a = rng.choice(family_pools[f1])
            b = rng.choice(family_pools[f2])
            if a["id"] != b["id"]:
                return a["id"], b["id"]
        return None

    for i in range(6):
        pair = pick_unrelated_pair()
        if pair:
            relationships.append({"a": pair[0], "b": pair[1], "type": "EXTREME_GRUDGE", "note": f"Family feud #{i+1}"})

    for i in range(10):
        pair = pick_unrelated_pair()
        if pair:
            relationships.append({"a": pair[0], "b": pair[1], "type": "HARD_GRUDGE", "note": f"No same table #{i+1}"})

    for i in range(12):
        pair = pick_unrelated_pair()
        if pair:
            relationships.append({"a": pair[0], "b": pair[1], "type": "SOFT_GRUDGE", "note": f"Mild awkwardness #{i+1}"})

    # Happy best friends pairs
    for _ in range(25):
        if len(single_ids) < 2:
            break
        a, b = rng.sample(single_ids, 2)
        relationships.append({"a": a, "b": b, "type": "BEST_FRIENDS", "weight": rng.randint(1, 3), "note": "College/cousin gang"})

    return {
        "weddingId": "demo-shaadi-400",
        "title": "Demo Grand Shaadi (400 Guests / 50 Tables)",
        "hall": hall,
        "guests": guests,
        "relationships": relationships,
        "pinnedTables": {},
    }


def main():
    out_dir = Path("sample-data")
    out_dir.mkdir(parents=True, exist_ok=True)
    data = build_dataset()

    json_path = out_dir / "wedding_400_guests.json"
    json_path.write_text(json.dumps(data, indent=2), encoding="utf-8")

    csv_path = out_dir / "wedding_400_guests.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["id", "name", "ageGroup", "age", "side", "familyGroup", "needs", "coupleWith", "mustSitWith"])
        for g in data["guests"]:
            writer.writerow([
                g["id"], g["name"], g["ageGroup"], g.get("age", ""), g["side"],
                g["familyGroup"], ";".join(g["needs"]), g.get("coupleWith") or "", g.get("mustSitWith") or ""
            ])

    print(f"Generated {len(data['guests'])} guests, {len(data['hall']['tables'])} tables, {len(data['relationships'])} rules.")
    print(f"Saved: {json_path} and {csv_path}")


if __name__ == "__main__":
    main()