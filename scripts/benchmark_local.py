"""
Zero-AWS local benchmark script!
Mirrors Lambda 1 (ValidateAndGroup Fevicol Union-Find + dist matrix) in Python
and runs Worker 9 (OR-Tools CP-SAT) on sample-data/wedding_400_guests.json.
"""

import json
import math
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path("lambdas/python-cpsat-solver").resolve()))


class UnionFind:
    def __init__(self, n: int):
        self.p = list(range(n))

    def find(self, x: int) -> int:
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a: int, b: int):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.p[rb] = ra


def build_problem(raw: dict) -> dict:
    hall = raw["hall"]
    guests = raw["guests"]
    rels = raw["relationships"]
    max_cap = max(t["capacity"] for t in hall["tables"])

    idx_map = {g["id"]: i for i, g in enumerate(guests)}
    uf = UnionFind(len(guests))
    for i, g in enumerate(guests):
        if g.get("coupleWith") in idx_map:
            uf.union(i, idx_map[g["coupleWith"]])
        if g.get("mustSitWith") in idx_map:
            uf.union(i, idx_map[g["mustSitWith"]])

    comps = {}
    for i, g in enumerate(guests):
        comps.setdefault(uf.find(i), []).append(g)

    fam_map = {}
    blocks = []
    g_to_b = {}
    synth = []
    for members in comps.values():
        chunks = [members[i:i + max_cap] for i in range(0, len(members), max_cap)]
        b_idxs = []
        for ch in chunks:
            b_idx = len(blocks)
            fam = ch[0]["familyGroup"]
            fam_map.setdefault(fam, len(fam_map))
            needs = sorted({n for m in ch for n in m["needs"]})
            for m in ch:
                g_to_b[m["id"]] = b_idx
            blocks.append({
                "id": f"Block_{b_idx}",
                "idx": b_idx,
                "memberIds": [m["id"] for m in ch],
                "memberNames": [m["name"] for m in ch],
                "size": len(ch),
                "hasElderly": any(m["ageGroup"] == "elderly" for m in ch),
                "needs": needs,
                "familyIdx": fam_map[fam],
                "pinnedTableIdx": -1,
            })
            b_idxs.append(b_idx)
        for i in range(len(b_idxs) - 1):
            synth.append({"a": b_idxs[i], "b": b_idxs[i + 1], "type": "MUST_NEIGHBOR", "weight": 1})

    edges = []
    for r in rels:
        ba, bb = g_to_b.get(r["a"]), g_to_b.get(r["b"])
        if ba is not None and bb is not None and ba != bb:
            edges.append({"a": min(ba, bb), "b": max(ba, bb), "type": r["type"], "weight": r.get("weight", 1)})
    edges.extend(synth)

    zones = hall["zones"]
    tables = []
    for idx, t in enumerate(hall["tables"]):
        tables.append({
            "idx": idx,
            "id": t["id"],
            "capacity": t["capacity"],
            "tags": t["tags"],
            "distFood": round(math.hypot(t["x"] - zones["food"]["x"], t["y"] - zones["food"]["y"]), 2),
            "distDj": round(math.hypot(t["x"] - zones["dj"]["x"], t["y"] - zones["dj"]["y"]), 2),
            "distExit": round(math.hypot(t["x"] - zones["exit"]["x"], t["y"] - zones["exit"]["y"]), 2),
            "pinned": False,
        })

    n_t = len(tables)
    dist = [[0.0] * n_t for _ in range(n_t)]
    for i in range(n_t):
        for j in range(i + 1, n_t):
            d = round(math.hypot(hall["tables"][i]["x"] - hall["tables"][j]["x"], hall["tables"][i]["y"] - hall["tables"][j]["y"]), 2)
            dist[i][j] = dist[j][i] = d

    return {
        "extremeGrudgeRadiusM": 8.0,
        "tables": tables,
        "tableDistMatrix": dist,
        "blocks": blocks,
        "edges": edges,
    }


def main():
    raw = json.loads(Path("sample-data/wedding_400_guests.json").read_text(encoding="utf-8"))
    t0 = time.perf_counter()
    prob = build_problem(raw)
    print(f"Fevicol compression: {len(raw['guests'])} guests -> {len(prob['blocks'])} blocks in {(time.perf_counter()-t0)*1000:.1f} ms")
    print(f"Edges after collapsing: {len(prob['edges'])}")

    try:
        import handler as cpsat_handler
    except ImportError as exc:
        print(f"Install ortools to run CP-SAT benchmark (`pip install ortools`): {exc}")
        return

    res = cpsat_handler.solve_cpsat(prob, {"workerId": "local-cpsat", "seed": 909, "weightProfile": "zero_drama", "timeBudgetMs": 1500})
    print(json.dumps({k: v for k, v in res.items() if k != "assignment"}, indent=2))


if __name__ == "__main__":
    main()