import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { randomUUID } from "node:crypto";
import type {
  CompactEdge,
  Guest,
  RelationshipType,
  SolveRequest,
  SolverProblem,
  SuperNode,
  WorkerConfig,
} from "../shared/types.js";

const s3 = new S3Client({});
const ARTIFACT_BUCKET = process.env.ARTIFACT_BUCKET!;
const EXTREME_GRUDGE_RADIUS_M = 8.0; // "No eye contact" distance

// Tiny Union-Find helper: groups connected people into one Fevicol Block
class UnionFind {
  private parent: number[];
  private rank: number[];

  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
    this.rank = new Array(n).fill(0);
  }

  find(x: number): number {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]];
      x = this.parent[x];
    }
    return x;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (this.rank[ra] < this.rank[rb]) this.parent[ra] = rb;
    else if (this.rank[ra] > this.rank[rb]) this.parent[rb] = ra;
    else {
      this.parent[rb] = ra;
      this.rank[ra]++;
    }
  }
}

const dist2D = (ax: number, ay: number, bx: number, by: number): number =>
  Math.round(Math.hypot(ax - bx, ay - by) * 100) / 100;

// If a joint family has > 8 people, split into chunks WITHOUT separating parent & kid
function splitKeepingParentKidSubunits(members: Guest[], maxTableCap: number): Guest[][] {
  if (members.length <= maxTableCap) return [members];

  const subUf = new UnionFind(members.length);
  const idxById = new Map(members.map((m, i) => [m.id, i]));

  members.forEach((m, i) => {
    if (m.mustSitWith && idxById.has(m.mustSitWith)) {
      subUf.union(i, idxById.get(m.mustSitWith)!);
    }
  });

  const subUnitsMap = new Map<number, Guest[]>();
  members.forEach((m, i) => {
    const root = subUf.find(i);
    if (!subUnitsMap.has(root)) subUnitsMap.set(root, []);
    subUnitsMap.get(root)!.push(m);
  });

  const subUnits = [...subUnitsMap.values()].sort((a, b) => b.length - a.length);
  const chunks: Guest[][] = [];
  for (const unit of subUnits) {
    const target = chunks.find((c) => c.length + unit.length <= maxTableCap);
    if (target) {
      target.push(...unit);
    } else if (unit.length <= maxTableCap) {
      chunks.push([...unit]);
    } else {
      for (let i = 0; i < unit.length; i += maxTableCap) {
        chunks.push(unit.slice(i, i + maxTableCap));
      }
    }
  }
  return chunks.length > 0 ? chunks : [members];
}

export const handler = async (event: SolveRequest) => {
  const startedAt = Date.now();
  const jobId = randomUUID();
  const warnings: string[] = [];

  const { hall, guests, relationships, pinnedTables = {}, weddingId } = event;
  if (!hall?.tables?.length || !guests?.length) {
    throw new Error("Invalid solve payload: hall.tables and guests are required.");
  }

  // 1. Check total seats >= total guests
  const maxTableCap = Math.max(...hall.tables.map((t) => t.capacity));
  const totalSeats = hall.tables.reduce((sum, t) => sum + t.capacity, 0);
  if (guests.length > totalSeats) {
    throw new Error(`Impossible layout: ${guests.length} guests exceed ${totalSeats} chairs.`);
  }

  const guestIdxMap = new Map<string, number>();
  guests.forEach((g, idx) => guestIdxMap.set(g.id, idx));

  const tableIdxById = new Map<string, number>();
  hall.tables.forEach((t, idx) => tableIdxById.set(t.id, idx));

  // Track which tables the user locked ("Pin & Re-Solve")
  const pinnedTableByGuest = new Map<string, number>();
  const pinnedTableIndices = new Set<number>();
  for (const [tableId, guestIds] of Object.entries(pinnedTables)) {
    const tIdx = tableIdxById.get(tableId);
    if (tIdx === undefined) continue;
    pinnedTableIndices.add(tIdx);
    for (const gId of guestIds) pinnedTableByGuest.set(gId, tIdx);
  }

  // 2. Run Fevicol Grouping (Union-Find on coupleWith + mustSitWith)
  const uf = new UnionFind(guests.length);
  for (let i = 0; i < guests.length; i++) {
    const g = guests[i];
    if (g.coupleWith && guestIdxMap.has(g.coupleWith)) {
      uf.union(i, guestIdxMap.get(g.coupleWith)!);
    }
    if (g.mustSitWith && guestIdxMap.has(g.mustSitWith)) {
      uf.union(i, guestIdxMap.get(g.mustSitWith)!);
    }
  }

  const rawComponents = new Map<number, Guest[]>();
  const rootByGuestId = new Map<string, number>();
  for (let i = 0; i < guests.length; i++) {
    const root = uf.find(i);
    rootByGuestId.set(guests[i].id, root);
    if (!rawComponents.has(root)) rawComponents.set(root, []);
    rawComponents.get(root)!.push(guests[i]);
  }

  // 3. Catch self-contradictions (e.g., glued couple marked as enemies)
  for (const rel of relationships) {
    if (rel.type === "HARD_GRUDGE" || rel.type === "EXTREME_GRUDGE") {
      const ra = rootByGuestId.get(rel.a);
      const rb = rootByGuestId.get(rel.b);
      if (ra !== undefined && ra === rb) {
        throw new Error(
          `Contradictory rule: ${rel.a} and ${rel.b} are glued together but marked ${rel.type}.`
        );
      }
    }
  }

  // 4. Build final SuperNode blocks (split oversized families & respect pins)
  const familyIdMap = new Map<string, number>();
  const getFamilyIdx = (name: string): number => {
    if (!familyIdMap.has(name)) familyIdMap.set(name, familyIdMap.size);
    return familyIdMap.get(name)!;
  };

  const blocks: SuperNode[] = [];
  const blockIdxByGuest = new Map<string, number>();
  const syntheticEdges: CompactEdge[] = [];

  for (const members of rawComponents.values()) {
    const pinGroups = new Map<number, Guest[]>();
    for (const m of members) {
      const pt = pinnedTableByGuest.get(m.id) ?? -1;
      if (!pinGroups.has(pt)) pinGroups.set(pt, []);
      pinGroups.get(pt)!.push(m);
    }

    const chunks: Guest[][] = [];
    for (const [pt, subset] of pinGroups.entries()) {
      if (subset.length > maxTableCap) {
        warnings.push(
          `Joint family (${subset.length} guests, ${subset[0].familyGroup}) exceeds table size ${maxTableCap}; auto-split into neighboring tables.`
        );
      }
      const splitChunks = splitKeepingParentKidSubunits(subset, maxTableCap);
      if (pt >= 0 && splitChunks.length > 1) {
        warnings.push(`Pinned table ${hall.tables[pt].id} holds oversized group.`);
      }
      chunks.push(...splitChunks);
    }

    const chunkBlockIndices: number[] = [];
    for (const chunk of chunks) {
      const idx = blocks.length;
      const needsSet = new Set<string>();
      let hasElderly = false;
      let kidAgeSum = 0;
      let kidCount = 0;
      let pinnedTableIdx = -1;

      for (const m of chunk) {
        blockIdxByGuest.set(m.id, idx);
        m.needs.forEach((n) => needsSet.add(n));
        if (m.ageGroup === "elderly") hasElderly = true;
        if (m.ageGroup === "kid") {
          kidCount++;
          kidAgeSum += m.age ?? 6;
        }
        if (pinnedTableByGuest.has(m.id)) {
          pinnedTableIdx = pinnedTableByGuest.get(m.id)!;
        }
      }

      blocks.push({
        id: `Block_${idx}`,
        idx,
        memberIds: chunk.map((m) => m.id),
        memberNames: chunk.map((m) => m.name),
        size: chunk.length,
        hasElderly,
        hasKid: kidCount > 0,
        kidAvgAge: kidCount > 0 ? Math.round(kidAgeSum / kidCount) : -1,
        needs: Array.from(needsSet),
        side: chunk[0].side,
        familyGroup: chunk[0].familyGroup,
        familyIdx: getFamilyIdx(chunk[0].familyGroup),
        dramaDegree: 0,
        pinnedTableIdx,
      });
      chunkBlockIndices.push(idx);
    }

    // Tell the solver split family chunks must stay at neighboring tables
    for (let i = 0; i < chunkBlockIndices.length - 1; i++) {
      syntheticEdges.push({
        a: chunkBlockIndices[i],
        b: chunkBlockIndices[i + 1],
        type: "MUST_NEIGHBOR",
        weight: 1,
        note: "Split joint family must sit at adjacent tables",
      });
    }
  }

  // 5. Collapse guest-level rules into block-level edges (strongest grudge wins)
  const edgeDedup = new Map<string, CompactEdge>();
  const severity: Record<RelationshipType, number> = {
    HARD_GRUDGE: 5,
    EXTREME_GRUDGE: 4,
    MUST_NEIGHBOR: 3,
    SOFT_GRUDGE: 2,
    BEST_FRIENDS: 1,
  };

  for (const rel of relationships) {
    const ba = blockIdxByGuest.get(rel.a);
    const bb = blockIdxByGuest.get(rel.b);
    if (ba === undefined || bb === undefined || ba === bb) continue;

    const u = Math.min(ba, bb);
    const v = Math.max(ba, bb);
    const key = `${u}:${v}`;
    const existing = edgeDedup.get(key);

    if (!existing) {
      edgeDedup.set(key, { a: u, b: v, type: rel.type, weight: Math.max(1, Math.round(rel.weight ?? 1)), note: rel.note });
    } else if (existing.type === "BEST_FRIENDS" && rel.type === "BEST_FRIENDS") {
      existing.weight += Math.max(1, Math.round(rel.weight ?? 1));
    } else if (severity[rel.type] > severity[existing.type]) {
      edgeDedup.set(key, { a: u, b: v, type: rel.type, weight: Math.max(1, Math.round(rel.weight ?? 1)), note: rel.note });
    }
  }

  const edges: CompactEdge[] = [...edgeDedup.values(), ...syntheticEdges];

  for (const e of edges) {
    if (e.type === "HARD_GRUDGE" || e.type === "EXTREME_GRUDGE") {
      blocks[e.a].dramaDegree += 2;
      blocks[e.b].dramaDegree += 2;
    } else if (e.type === "SOFT_GRUDGE") {
      blocks[e.a].dramaDegree += 1;
      blocks[e.b].dramaDegree += 1;
    }
  }

  // 6. Compute zone distances & auto-expand near_food if not enough chairs for elders
  const tablesWithDist = hall.tables.map((t, idx) => ({
    idx,
    id: t.id,
    capacity: t.capacity,
    tags: [...t.tags],
    distFood: dist2D(t.x, t.y, hall.zones.food.x, hall.zones.food.y),
    distStage: dist2D(t.x, t.y, hall.zones.stage.x, hall.zones.stage.y),
    distDj: dist2D(t.x, t.y, hall.zones.dj.x, hall.zones.dj.y),
    distExit: dist2D(t.x, t.y, hall.zones.exit.x, hall.zones.exit.y),
    pinned: pinnedTableIndices.has(idx),
  }));

  const elderlySeatsNeeded = blocks
    .filter((b) => b.needs.includes("near_food") || b.hasElderly)
    .reduce((s, b) => s + b.size, 0);

  let foodSeats = tablesWithDist
    .filter((t) => t.tags.includes("near_food"))
    .reduce((s, t) => s + t.capacity, 0);

  if (foodSeats < elderlySeatsNeeded) {
    warnings.push(`Only ${foodSeats} near_food seats for ${elderlySeatsNeeded} elderly guests; auto-expanding food zone.`);
    const extraTables = [...tablesWithDist]
      .filter((t) => !t.tags.includes("near_food"))
      .sort((a, b) => a.distFood - b.distFood);
    for (const t of extraTables) {
      if (foodSeats >= elderlySeatsNeeded) break;
      t.tags.push("near_food");
      foodSeats += t.capacity;
    }
  }

  // 7. Precompute table-to-table distance matrix (saves Rust from slow sqrt() inside loops)
  const nT = tablesWithDist.length;
  const tableDistMatrix: number[][] = Array.from({ length: nT }, () => new Array(nT).fill(0));
  for (let i = 0; i < nT; i++) {
    for (let j = i + 1; j < nT; j++) {
      const d = dist2D(hall.tables[i].x, hall.tables[i].y, hall.tables[j].x, hall.tables[j].y);
      tableDistMatrix[i][j] = d;
      tableDistMatrix[j][i] = d;
    }
  }

  // 8. Save full problem JSON to S3 (Claim-Check pattern)
  const problem: SolverProblem = {
    weddingId,
    jobId,
    extremeGrudgeRadiusM: EXTREME_GRUDGE_RADIUS_M,
    tables: tablesWithDist,
    tableDistMatrix,
    blocks,
    edges,
  };

  const problemKey = `executions/${jobId}/problem.json`;
  await s3.send(
    new PutObjectCommand({
      Bucket: ARTIFACT_BUCKET,
      Key: problemKey,
      Body: JSON.stringify(problem),
      ContentType: "application/json",
    })
  );

  // 9. Return tiny configs for 8 Rust workers + 1 Python OR-Tools backup worker
  const workerConfigs: WorkerConfig[] = [
    { workerId: "rust-w1", seed: 101, weightProfile: "balanced",       timeBudgetMs: 1150 },
    { workerId: "rust-w2", seed: 202, weightProfile: "balanced",       timeBudgetMs: 1150 },
    { workerId: "rust-w3", seed: 303, weightProfile: "balanced",       timeBudgetMs: 1150 },
    { workerId: "rust-w4", seed: 404, weightProfile: "balanced",       timeBudgetMs: 1150 },
    { workerId: "rust-w5", seed: 505, weightProfile: "zero_drama",     timeBudgetMs: 1150 },
    { workerId: "rust-w6", seed: 606, weightProfile: "zero_drama",     timeBudgetMs: 1150 },
    { workerId: "rust-w7", seed: 707, weightProfile: "family_cluster", timeBudgetMs: 1150 },
    { workerId: "rust-w8", seed: 808, weightProfile: "elders_first",   timeBudgetMs: 1150 },
  ];

  const cpsatConfig: WorkerConfig = {
    workerId: "cpsat-backup",
    seed: 909,
    weightProfile: "zero_drama",
    timeBudgetMs: 1500,
  };

  return {
    weddingId,
    jobId,
    problemRef: { bucket: ARTIFACT_BUCKET, key: problemKey },
    workerConfigs,
    cpsatConfig,
    warnings,
    summaryStats: {
      totalGuests: guests.length,
      totalBlocks: blocks.length,
      compressionRatio: Math.round((guests.length / blocks.length) * 100) / 100,
      totalTables: tablesWithDist.length,
      totalEdges: edges.length,
      validateMs: Date.now() - startedAt,
    },
  };
};