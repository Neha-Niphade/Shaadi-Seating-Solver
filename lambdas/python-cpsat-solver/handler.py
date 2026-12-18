"""Worker 9 — Exact Mathematical Solver Backup (Google OR-Tools CP-SAT)."""

import json
import time
from ortools.sat.python import cp_model


def solve_cpsat(prob: dict, cfg: dict) -> dict:
    t0 = time.perf_counter()
    tables, blocks, edges = prob["tables"], prob["blocks"], prob["edges"]
    dist = prob["tableDistMatrix"]
    ext_radius = prob.get("extremeGrudgeRadiusM", 8.0)
    n_b, n_t = len(blocks), len(tables)

    model = cp_model.CpModel()

    # Decision variable: x[(b, t)] == 1 means Block b sits at Table t
    x = {(b, t): model.NewBoolVar(f"x_{b}_{t}") for b in range(n_b) for t in range(n_t)}

    # 1. Each block sits at exactly 1 table (respecting locked/pinned tables)
    for b in range(n_b):
        if blocks[b]["pinnedTableIdx"] >= 0:
            model.Add(x[(b, blocks[b]["pinnedTableIdx"])] == 1)
        else:
            allowed = [x[(b, t)] for t in range(n_t) if not tables[t].get("pinned", False)]
            model.AddExactlyOne(allowed if allowed else [x[(b, t)] for t in range(n_t)])

    # 2. Never exceed table chair capacity
    for t in range(n_t):
        model.Add(sum(blocks[b]["size"] * x[(b, t)] for b in range(n_b)) <= tables[t]["capacity"])

    # 3. Hard & Extreme Grudges (strict rules) + Soft bonuses/penalties
    obj_terms = []
    for e in edges:
        a, b, etype, w = e["a"], e["b"], e["type"], int(e.get("weight", 1))
        if etype == "HARD_GRUDGE":
            for t in range(n_t):
                model.Add(x[(a, t)] + x[(b, t)] <= 1)
        elif etype == "EXTREME_GRUDGE":
            for t1 in range(n_t):
                for t2 in range(n_t):
                    if t1 == t2 or dist[t1][t2] <= ext_radius:
                        model.Add(x[(a, t1)] + x[(b, t2)] <= 1)
        elif etype == "SOFT_GRUDGE":
            for t in range(n_t):
                same = model.NewBoolVar(f"sg_{a}_{b}_{t}")
                model.AddBoolAnd([x[(a, t)], x[(b, t)]]).OnlyEnforceIf(same)
                model.AddBoolOr([x[(a, t)].Not(), x[(b, t)].Not()]).OnlyEnforceIf(same.Not())
                obj_terms.append(500 * w * same)
        elif etype == "BEST_FRIENDS":
            for t in range(n_t):
                same = model.NewBoolVar(f"bf_{a}_{b}_{t}")
                model.AddBoolAnd([x[(a, t)], x[(b, t)]]).OnlyEnforceIf(same)
                model.AddBoolOr([x[(a, t)].Not(), x[(b, t)].Not()]).OnlyEnforceIf(same.Not())
                obj_terms.append(-30 * w * same)
        elif etype == "MUST_NEIGHBOR":
            for t1 in range(n_t):
                allowed = [x[(b, t2)] for t2 in range(n_t) if t1 == t2 or dist[t1][t2] <= 6.5]
                if allowed:
                    model.Add(sum(allowed) >= x[(a, t1)])

    # 4. Elderly proximity & wheelchair accessibility
    for b_idx, blk in enumerate(blocks):
        needs = set(blk.get("needs", []))
        needs_ground = "wheelchair" in needs or "easy_exit" in needs
        is_elder = blk.get("hasElderly", False) or "near_food" in needs
        for t_idx, tbl in enumerate(tables):
            tags = set(tbl.get("tags", []))
            pen = 0
            if needs_ground and not ("ground" in tags or "easy_exit" in tags):
                pen += 25000
            if is_elder:
                if int(tbl["distFood"]) > 8:
                    pen += (int(tbl["distFood"]) - 8) * 12
                if int(tbl["distDj"]) < 14:
                    pen += (14 - int(tbl["distDj"])) * 20
            if pen != 0:
                obj_terms.append(pen * x[(b_idx, t_idx)])

    model.Minimize(sum(obj_terms))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = cfg.get("timeBudgetMs", 1500) / 1000.0
    solver.parameters.num_search_workers = 2
    solver.parameters.random_seed = int(cfg.get("seed", 909))

    status = solver.Solve(model)
    elapsed_ms = int((time.perf_counter() - t0) * 1000)

    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return {
            "workerId": cfg["workerId"], "engine": "python-cpsat",
            "weightProfile": cfg["weightProfile"], "iterations": 0,
            "elapsedMs": elapsed_ms, "assignment": [], "skipped": True,
            "error": "No feasible hard-constraint solution found within time budget.",
        }

    assignment = [0] * n_b
    table_blocks = [[] for _ in range(n_t)]
    table_used = [0] * n_t
    for b in range(n_b):
        for t in range(n_t):
            if solver.Value(x[(b, t)]) == 1:
                assignment[b] = t
                table_blocks[t].append(b)
                table_used[t] += blocks[b]["size"]
                break

    elder_food = [tables[assignment[b]]["distFood"] for b in range(n_b) if blocks[b]["hasElderly"]]
    elder_dj = [tables[assignment[b]]["distDj"] for b in range(n_b) if blocks[b]["hasElderly"]]
    min_enemy = 99.0
    for e in edges:
        if e["type"] in ("HARD_GRUDGE", "EXTREME_GRUDGE"):
            t1, t2 = assignment[e["a"]], assignment[e["b"]]
            min_enemy = min(min_enemy, 0.0 if t1 == t2 else dist[t1][t2])

    access_v = sum(
        1 for b_idx, blk in enumerate(blocks)
        if ("wheelchair" in blk.get("needs", []) or "easy_exit" in blk.get("needs", []))
        and not ("ground" in tables[assignment[b_idx]].get("tags", []) or "easy_exit" in tables[assignment[b_idx]].get("tags", []))
    )
    family_score = sum(
        1 for t in range(n_t)
        for i in range(len(table_blocks[t]))
        for j in range(i + 1, len(table_blocks[t]))
        if blocks[table_blocks[t][i]]["familyIdx"] == blocks[table_blocks[t][j]]["familyIdx"]
    )
    lonely_count = sum(1 for u in table_used if 0 < u <= 2)

    return {
        "workerId": cfg["workerId"], "engine": "python-cpsat",
        "weightProfile": cfg["weightProfile"], "iterations": int(solver.NumBranches()),
        "elapsedMs": elapsed_ms, "assignment": assignment,
        "breakdown": {
            "totalScore": int(solver.ObjectiveValue()),
            "hardGrudgeViolations": 0,
            "extremeGrudgeViolations": 0,
            "softGrudgeViolations": sum(1 for e in edges if e["type"] == "SOFT_GRUDGE" and assignment[e["a"]] == assignment[e["b"]]),
            "accessibilityViolations": access_v,
            "elderlyAvgFoodDistM": round(sum(elder_food) / len(elder_food), 2) if elder_food else 0.0,
            "elderlyMinDjDistM": round(min(elder_dj), 2) if elder_dj else 0.0,
            "friendPairsTogether": sum(1 for e in edges if e["type"] == "BEST_FRIENDS" and assignment[e["a"]] == assignment[e["b"]]),
            "familyClusterScore": family_score,
            "lonelyTablesCount": lonely_count,
            "minEnemyDistM": round(min_enemy, 2),
        },
    }


def handler(event, context):
    import boto3
    s3 = boto3.client("s3")
    cfg = event["workerConfig"]
    if "problem" in event:
        prob = event["problem"]
    else:
        ref = event["problemRef"]
        obj = s3.get_object(Bucket=ref["bucket"], Key=ref["key"])
        prob = json.loads(obj["Body"].read().decode("utf-8"))
    return solve_cpsat(prob, cfg)