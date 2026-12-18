import type { Guest, HallLayout, Relationship } from "../../amplify/functions/shared/types";
import { checkTablePlacement, getDistances } from "./tableLayout";

export type ConflictKind =
  | "HARD_GRUDGE"
  | "EXTREME_GRUDGE"
  | "SOFT_GRUDGE"
  | "OVER_CAPACITY"
  | "COUPLE_SPLIT"
  | "KID_SEPARATED"
  | "ACCESSIBILITY"
  | "TABLE_OVERLAP"
  | "CONTRADICTION"
  | "UNSEATED_GUEST"
  | "ELDERLY_NEAR_DJ"
  | "ELDERLY_FAR_FOOD";

export type ConflictSeverity = "error" | "warning";

export type ConflictFixAction =
  | "auto_fix_seating"
  | "snap_table"
  | "remove_rule"
  | "unlink_pair"
  | "add_table"
  | "none";

export interface ConflictIssue {
  id: string;
  kind: ConflictKind;
  severity: ConflictSeverity;
  message: string;
  tableIds: string[];
  guestIds: string[];
  relationshipIndex?: number;
  fixAction: ConflictFixAction;
}

export interface DragFeedback {
  ok: boolean;
  deltaScore: number;
  movedIds: string[];
  blockingReasons: string[];
  warnings: string[];
  messages: string[];
}

export interface TableConflictStatus {
  hasHardConflict: boolean;
  hasExtremeConflict: boolean;
  hasSoftConflict: boolean;
  hasGroupSplit: boolean;
  hasAccessibilityIssue: boolean;
  hasOverlap: boolean;
  overCapacity: boolean;
}

export interface HallAuditResult {
  issues: ConflictIssue[];
  tableIssues: Record<string, ConflictIssue[]>;
  tableStatus: Record<string, TableConflictStatus>;
  errorCount: number;
  warningCount: number;
  unseatedGuestIds: string[];
  hasContradiction: boolean;
}

export interface AutoResolveResult {
  assignment: Record<string, string[]>;
  fixedCount: number;
  beforeErrors: number;
  afterErrors: number;
  afterWarnings: number;
  blockedByPins: string[];
  summary: string;
}

const EXTREME_RADIUS_M = 8.0;
const ELDERLY_DJ_WARN_M = 12.0;
const ELDERLY_FOOD_WARN_M = 14.0;

// Tiny Union-Find helper matching backend validate-and-group/handler.ts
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

function buildFevicolUF(guests: Guest[]): {
  uf: UnionFind;
  idxById: Map<string, number>;
} {
  const uf = new UnionFind(guests.length);
  const idxById = new Map<string, number>();
  guests.forEach((g, i) => idxById.set(g.id, i));

  for (let i = 0; i < guests.length; i++) {
    const g = guests[i];
    if (g.coupleWith && idxById.has(g.coupleWith)) {
      uf.union(i, idxById.get(g.coupleWith)!);
    }
    if (g.mustSitWith && idxById.has(g.mustSitWith)) {
      uf.union(i, idxById.get(g.mustSitWith)!);
    }
  }
  return { uf, idxById };
}

/** Returns all guest IDs glued to `guestId` via coupleWith/mustSitWith (transitively). */
export function getFevicolGroupIds(guestId: string, guests: Guest[]): string[] {
  const { uf, idxById } = buildFevicolUF(guests);
  const startIdx = idxById.get(guestId);
  if (startIdx === undefined) return [guestId];
  const root = uf.find(startIdx);
  const members: string[] = [];
  for (let i = 0; i < guests.length; i++) {
    if (uf.find(i) === root) members.push(guests[i].id);
  }
  return members;
}

/**
 * Checks whether two guests are transitively glued inside the same Fevicol block
 * while having a HARD_GRUDGE or EXTREME_GRUDGE (prevents crashing AWS Lambda 1).
 */
export function findContradiction(
  guests: Guest[],
  relationships: Relationship[],
  extraLink?: { a: string; b: string }
): { aName: string; bName: string; type: string } | null {
  const { uf, idxById } = buildFevicolUF(guests);
  if (extraLink && idxById.has(extraLink.a) && idxById.has(extraLink.b)) {
    uf.union(idxById.get(extraLink.a)!, idxById.get(extraLink.b)!);
  }
  const byId = new Map(guests.map((g) => [g.id, g]));
  for (const rel of relationships) {
    if (rel.type !== "HARD_GRUDGE" && rel.type !== "EXTREME_GRUDGE") continue;
    const ia = idxById.get(rel.a);
    const ib = idxById.get(rel.b);
    if (ia !== undefined && ib !== undefined && uf.find(ia) === uf.find(ib)) {
      return {
        aName: byId.get(rel.a)?.name ?? rel.a,
        bName: byId.get(rel.b)?.name ?? rel.b,
        type: rel.type,
      };
    }
  }
  return null;
}

function buildGuestTableMap(assignment: Record<string, string[]>): Map<string, string> {
  const guestTable = new Map<string, string>();
  for (const [tId, ids] of Object.entries(assignment)) {
    for (const id of ids) guestTable.set(id, tId);
  }
  return guestTable;
}

/**
 * Evaluates moving one guest (or their entire Fevicol family block when `moveGroup = true`)
 * onto `targetTableId` BEFORE committing the change.
 */
export function evaluateGuestMove(
  guestId: string,
  targetTableId: string,
  currentAssignment: Record<string, string[]>,
  hall: HallLayout,
  guests: Guest[],
  relationships: Relationship[],
  options?: { moveGroup?: boolean; pinnedTableIds?: Set<string> }
): DragFeedback {
  const moveGroup = options?.moveGroup ?? false;
  const pinnedTableIds = options?.pinnedTableIds;
  const guestById = new Map(guests.map((g) => [g.id, g]));
  const tableById = new Map(hall.tables.map((t) => [t.id, t]));
  const targetTable = tableById.get(targetTableId);
  const draggedGuest = guestById.get(guestId);

  if (!targetTable || !draggedGuest) {
    return {
      ok: false,
      deltaScore: -1000,
      movedIds: [guestId],
      blockingReasons: ["Invalid table or guest."],
      warnings: [],
      messages: ["Invalid table or guest."],
    };
  }

  const movedIds = moveGroup ? getFevicolGroupIds(guestId, guests) : [guestId];
  const movedSet = new Set(movedIds);
  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  let deltaScore = 0;

  const guestTable = buildGuestTableMap(currentAssignment);

  // 1. Pinned table check (warn if dropping onto or pulling from a locked table)
  if (pinnedTableIds?.has(targetTableId)) {
    warnings.push(`${targetTableId} is locked (pinned).`);
  }
  for (const mid of movedIds) {
    const src = guestTable.get(mid);
    if (src && src !== targetTableId && pinnedTableIds?.has(src)) {
      warnings.push(`Moving ${guestById.get(mid)?.name ?? mid} out of locked table ${src}.`);
      break;
    }
  }

  // 2. Capacity check for the ENTIRE moved group
  const existingRemaining = (currentAssignment[targetTableId] ?? []).filter(
    (id) => !movedSet.has(id)
  );
  const newCount = existingRemaining.length + movedIds.length;
  if (newCount > targetTable.capacity) {
    deltaScore -= 500 * (newCount - targetTable.capacity);
    blockingReasons.push(
      `${targetTableId} does not have room for ${movedIds.length} guest(s) (${newCount}/${targetTable.capacity}).`
    );
  }

  // 3. Check ALL relationships touching ANY moved guest against everyone else
  const seenRel = new Set<string>();
  for (const rel of relationships) {
    const aMoved = movedSet.has(rel.a);
    const bMoved = movedSet.has(rel.b);
    if (!aMoved && !bMoved) continue;
    if (aMoved && bMoved) continue; // Moving together keeps them at targetTable

    const movedId = aMoved ? rel.a : rel.b;
    const otherId = aMoved ? rel.b : rel.a;
    const key = `${movedId}:${otherId}:${rel.type}`;
    if (seenRel.has(key)) continue;
    seenRel.add(key);

    const movedG = guestById.get(movedId);
    const otherG = guestById.get(otherId);
    const otherTableId = guestTable.get(otherId);
    if (!otherG || !otherTableId) continue;

    const otherTable = tableById.get(otherTableId);
    if (!otherTable) continue;
    const distM =
      otherTableId === targetTableId
        ? 0
        : Math.hypot(targetTable.x - otherTable.x, targetTable.y - otherTable.y);

    if (rel.type === "HARD_GRUDGE" && otherTableId === targetTableId) {
      deltaScore -= 1000;
      blockingReasons.push(
        `Hard Grudge: ${movedG?.name ?? movedId} cannot sit with ${otherG.name} at ${targetTableId}${rel.note ? ` (${rel.note})` : ""}.`
      );
    } else if (rel.type === "EXTREME_GRUDGE" && distM <= EXTREME_RADIUS_M) {
      deltaScore -= 800;
      blockingReasons.push(
        `Extreme Grudge: ${movedG?.name ?? movedId} would be only ${distM.toFixed(1)}m from ${otherG.name} (${otherTableId}; need > ${EXTREME_RADIUS_M}m).`
      );
    } else if (rel.type === "SOFT_GRUDGE" && otherTableId === targetTableId) {
      deltaScore -= 15;
      warnings.push(`Awkward pairing: ${movedG?.name ?? movedId} and ${otherG.name} share ${targetTableId}.`);
    } else if (rel.type === "BEST_FRIENDS" && otherTableId === targetTableId) {
      deltaScore += 30 * (rel.weight ?? 1);
      warnings.push(`Happy match: ${movedG?.name ?? movedId} joins friend ${otherG.name}.`);
    }
  }

  // 4. Split checks (couples AND parent-kid links in BOTH directions!)
  if (!moveGroup) {
    for (const g of guests) {
      if (g.id === guestId) {
        if (g.coupleWith && !movedSet.has(g.coupleWith)) {
          const pTable = guestTable.get(g.coupleWith);
          if (pTable && pTable !== targetTableId) {
            deltaScore -= 200;
            warnings.push(
              `Splits couple from ${guestById.get(g.coupleWith)?.name ?? g.coupleWith} (${pTable}).`
            );
          }
        }
        if (g.mustSitWith && !movedSet.has(g.mustSitWith)) {
          const parentTable = guestTable.get(g.mustSitWith);
          if (parentTable && parentTable !== targetTableId) {
            deltaScore -= 500;
            blockingReasons.push(
              `${g.name} must sit with ${guestById.get(g.mustSitWith)?.name ?? g.mustSitWith} (${parentTable}).`
            );
          }
        }
      } else {
        // Reverse check: dragging Mom/Dad away from a linked child!
        if (g.mustSitWith === guestId) {
          const kidTable = guestTable.get(g.id);
          if (kidTable && kidTable !== targetTableId) {
            deltaScore -= 500;
            blockingReasons.push(
              `Separates ${g.name} (${kidTable}) from linked parent ${draggedGuest.name}.`
            );
          }
        }
      }
    }
  }

  // 5. Accessibility & elderly comfort checks for moved guests
  const hasGroundTag =
    targetTable.tags.includes("ground") || targetTable.tags.includes("easy_exit");
  const d = getDistances(targetTable.x, targetTable.y, hall);

  for (const mid of movedIds) {
    const g = guestById.get(mid);
    if (!g) continue;
    if ((g.needs.includes("wheelchair") || g.needs.includes("easy_exit")) && !hasGroundTag) {
      deltaScore -= 250;
      warnings.push(`${g.name} needs ground/easy_exit seating (${targetTableId} lacks that tag).`);
    }
    if (g.ageGroup === "elderly" && d.dj < ELDERLY_DJ_WARN_M) {
      deltaScore -= 25;
      warnings.push(`Loud spot: ${targetTableId} is ${d.dj.toFixed(1)}m from the DJ booth.`);
    }
    if (g.ageGroup === "elderly" && d.food > ELDERLY_FOOD_WARN_M) {
      deltaScore -= 15;
      warnings.push(`Far from food: ${targetTableId} is ${d.food.toFixed(1)}m from the buffet.`);
    }
  }

  const ok = blockingReasons.length === 0;
  const messages = [...blockingReasons, ...warnings];
  if (messages.length === 0) {
    messages.push(
      movedIds.length > 1
        ? `All clear! Moved family block (${movedIds.length} guests) to ${targetTableId}.`
        : `All clear! Moved ${draggedGuest.name} to ${targetTableId}.`
    );
  }

  return { ok, deltaScore, movedIds, blockingReasons, warnings, messages };
}

/**
 * Full hall audit returning exact conflict issues per table, global counts,
 * contradictions, unseated guests, accessibility issues, and overlaps.
 */
export function auditHallDetailed(
  assignment: Record<string, string[]>,
  hall: HallLayout,
  guests: Guest[],
  relationships: Relationship[]
): HallAuditResult {
  const issues: ConflictIssue[] = [];
  const tableIssues: Record<string, ConflictIssue[]> = {};
  const tableStatus: Record<string, TableConflictStatus> = {};
  const tableById = new Map(hall.tables.map((t) => [t.id, t]));
  const guestById = new Map(guests.map((g) => [g.id, g]));
  const guestTable = buildGuestTableMap(assignment);

  for (const t of hall.tables) {
    const occ = assignment[t.id] ?? [];
    tableIssues[t.id] = [];
    tableStatus[t.id] = {
      hasHardConflict: false,
      hasExtremeConflict: false,
      hasSoftConflict: false,
      hasGroupSplit: false,
      hasAccessibilityIssue: false,
      hasOverlap: false,
      overCapacity: occ.length > t.capacity,
    };
  }

  const pushIssue = (issue: ConflictIssue) => {
    issues.push(issue);
    for (const tId of issue.tableIds) {
      if (!tableIssues[tId]) tableIssues[tId] = [];
      tableIssues[tId].push(issue);
    }
  };

  // 1. Transitive Fevicol contradictions (same block marked hard/extreme grudge)
  const { uf, idxById } = buildFevicolUF(guests);
  let hasContradiction = false;

  // 2. Table capacity & physical overlap checks
  for (const t of hall.tables) {
    const occ = assignment[t.id] ?? [];
    if (occ.length > t.capacity) {
      pushIssue({
        id: `cap-${t.id}`,
        kind: "OVER_CAPACITY",
        severity: "error",
        message: `${t.id} is over capacity (${occ.length}/${t.capacity} seats).`,
        tableIds: [t.id],
        guestIds: occ,
        fixAction: "auto_fix_seating",
      });
    }

    const chk = checkTablePlacement(t.x, t.y, t.id, hall);
    if (!chk.valid) {
      tableStatus[t.id].hasOverlap = true;
      pushIssue({
        id: `overlap-${t.id}`,
        kind: "TABLE_OVERLAP",
        severity: "error",
        message: `${t.id}: ${chk.reason ?? "Overlaps another table or zone."}`,
        tableIds: [t.id],
        guestIds: [],
        fixAction: "snap_table",
      });
    }
  }

  // 3. Relationship conflicts & contradictions
  relationships.forEach((rel, relIdx) => {
    const ga = guestById.get(rel.a);
    const gb = guestById.get(rel.b);
    if (!ga || !gb) return;

    const ia = idxById.get(rel.a);
    const ib = idxById.get(rel.b);
    if (
      (rel.type === "HARD_GRUDGE" || rel.type === "EXTREME_GRUDGE") &&
      ia !== undefined &&
      ib !== undefined &&
      uf.find(ia) === uf.find(ib)
    ) {
      hasContradiction = true;
      const tIds = Array.from(
        new Set([guestTable.get(rel.a), guestTable.get(rel.b)].filter((x): x is string => Boolean(x)))
      );
      for (const tid of tIds) tableStatus[tid].hasHardConflict = true;
      pushIssue({
        id: `contra-${relIdx}`,
        kind: "CONTRADICTION",
        severity: "error",
        message: `Impossible rule: ${ga.name} and ${gb.name} are glued together in a family block AND marked ${rel.type}.`,
        tableIds: tIds,
        guestIds: [rel.a, rel.b],
        relationshipIndex: relIdx,
        fixAction: "remove_rule",
      });
      return;
    }

    const ta = guestTable.get(rel.a);
    const tb = guestTable.get(rel.b);
    if (!ta || !tb) return;
    const tA = tableById.get(ta);
    const tB = tableById.get(tb);
    if (!tA || !tB) return;
    const distM = ta === tb ? 0 : Math.hypot(tA.x - tB.x, tA.y - tB.y);

    if (rel.type === "HARD_GRUDGE" && ta === tb) {
      tableStatus[ta].hasHardConflict = true;
      pushIssue({
        id: `hard-${relIdx}`,
        kind: "HARD_GRUDGE",
        severity: "error",
        message: `Hard Grudge at ${ta}: ${ga.name} & ${gb.name}${rel.note ? ` (${rel.note})` : ""}.`,
        tableIds: [ta],
        guestIds: [rel.a, rel.b],
        relationshipIndex: relIdx,
        fixAction: "auto_fix_seating",
      });
    } else if (rel.type === "EXTREME_GRUDGE" && distM <= EXTREME_RADIUS_M) {
      tableStatus[ta].hasExtremeConflict = true;
      tableStatus[tb].hasExtremeConflict = true;
      const tIds = ta === tb ? [ta] : [ta, tb];
      pushIssue({
        id: `ext-${relIdx}`,
        kind: "EXTREME_GRUDGE",
        severity: "error",
        message:
          ta === tb
            ? `Extreme Grudge at ${ta}: ${ga.name} & ${gb.name} share a table!`
            : `Extreme Grudge: ${ga.name} (${ta}) & ${gb.name} (${tb}) are only ${distM.toFixed(1)}m apart (need > ${EXTREME_RADIUS_M}m).`,
        tableIds: tIds,
        guestIds: [rel.a, rel.b],
        relationshipIndex: relIdx,
        fixAction: "auto_fix_seating",
      });
    } else if (rel.type === "SOFT_GRUDGE" && ta === tb) {
      tableStatus[ta].hasSoftConflict = true;
      pushIssue({
        id: `soft-${relIdx}`,
        kind: "SOFT_GRUDGE",
        severity: "warning",
        message: `Soft Grudge at ${ta}: ${ga.name} & ${gb.name}${rel.note ? ` (${rel.note})` : ""}.`,
        tableIds: [ta],
        guestIds: [rel.a, rel.b],
        relationshipIndex: relIdx,
        fixAction: "auto_fix_seating",
      });
    }
  });

  // 4. Couple & Parent-Kid splits (skip pairs whose connected block exceeds biggest table)
  const maxTableCap = Math.max(1, ...hall.tables.map((t) => t.capacity));
  const compSizes = new Map<number, number>();
  for (let i = 0; i < guests.length; i++) {
    const r = uf.find(i);
    compSizes.set(r, (compSizes.get(r) ?? 0) + 1);
  }

  const seenCouple = new Set<string>();
  for (const g of guests) {
    const gi = idxById.get(g.id);
    const oversized = gi !== undefined && (compSizes.get(uf.find(gi)) ?? 1) > maxTableCap;
    const tg = guestTable.get(g.id);

    if (g.coupleWith && guestById.has(g.coupleWith) && !oversized) {
      const pairKey = [g.id, g.coupleWith].sort().join(":");
      if (!seenCouple.has(pairKey)) {
        seenCouple.add(pairKey);
        const tp = guestTable.get(g.coupleWith);
        if (tg && tp && tg !== tp) {
          tableStatus[tg].hasGroupSplit = true;
          tableStatus[tp].hasGroupSplit = true;
          pushIssue({
            id: `couple-${pairKey}`,
            kind: "COUPLE_SPLIT",
            severity: "error",
            message: `Couple split: ${g.name} (${tg}) is separated from ${guestById.get(g.coupleWith)?.name ?? g.coupleWith} (${tp}).`,
            tableIds: [tg, tp],
            guestIds: [g.id, g.coupleWith],
            fixAction: "auto_fix_seating",
          });
        }
      }
    }

    if (g.mustSitWith && guestById.has(g.mustSitWith) && !oversized) {
      const tp = guestTable.get(g.mustSitWith);
      if (tg && tp && tg !== tp) {
        tableStatus[tg].hasGroupSplit = true;
        tableStatus[tp].hasGroupSplit = true;
        pushIssue({
          id: `kid-${g.id}`,
          kind: "KID_SEPARATED",
          severity: "error",
          message: `Family link split: ${g.name} (${tg}) must sit with ${guestById.get(g.mustSitWith)?.name ?? g.mustSitWith} (${tp}).`,
          tableIds: [tg, tp],
          guestIds: [g.id, g.mustSitWith],
          fixAction: "auto_fix_seating",
        });
      }
    }
  }

  // 5. Accessibility & Elderly comfort checks + Unseated guests
  const unseatedGuestIds: string[] = [];
  const elderlyNearDjTables = new Set<string>();
  const elderlyFarFoodTables = new Set<string>();

  for (const g of guests) {
    const tId = guestTable.get(g.id);
    if (!tId) {
      unseatedGuestIds.push(g.id);
      continue;
    }
    const t = tableById.get(tId);
    if (!t) {
      unseatedGuestIds.push(g.id);
      continue;
    }
    const hasGround = t.tags.includes("ground") || t.tags.includes("easy_exit");
    if ((g.needs.includes("wheelchair") || g.needs.includes("easy_exit")) && !hasGround) {
      tableStatus[tId].hasAccessibilityIssue = true;
      pushIssue({
        id: `access-${g.id}`,
        kind: "ACCESSIBILITY",
        severity: "error",
        message: `Accessibility: ${g.name} needs ground/easy_exit seating (${tId} lacks that tag).`,
        tableIds: [tId],
        guestIds: [g.id],
        fixAction: "auto_fix_seating",
      });
    }
    const d = getDistances(t.x, t.y, hall);
    if (g.ageGroup === "elderly" && d.dj < ELDERLY_DJ_WARN_M && !elderlyNearDjTables.has(tId)) {
      elderlyNearDjTables.add(tId);
      pushIssue({
        id: `edj-${tId}`,
        kind: "ELDERLY_NEAR_DJ",
        severity: "warning",
        message: `Elderly comfort: ${tId} has elderly guest(s) ${d.dj.toFixed(1)}m from the DJ booth.`,
        tableIds: [tId],
        guestIds: [g.id],
        fixAction: "auto_fix_seating",
      });
    }
    if (g.ageGroup === "elderly" && d.food > ELDERLY_FOOD_WARN_M && !elderlyFarFoodTables.has(tId)) {
      elderlyFarFoodTables.add(tId);
      pushIssue({
        id: `efood-${tId}`,
        kind: "ELDERLY_FAR_FOOD",
        severity: "warning",
        message: `Elderly comfort: ${tId} is ${d.food.toFixed(1)}m from the Food Buffet.`,
        tableIds: [tId],
        guestIds: [g.id],
        fixAction: "auto_fix_seating",
      });
    }
  }

  if (unseatedGuestIds.length > 0) {
    const totalSeats = hall.tables.reduce((s, t) => s + t.capacity, 0);
    pushIssue({
      id: "unseated-guests",
      kind: "UNSEATED_GUEST",
      severity: "error",
      message: `${unseatedGuestIds.length} guest(s) are not seated at any table (${guests.length} guests vs ${totalSeats} seats).`,
      tableIds: [],
      guestIds: unseatedGuestIds,
      fixAction: guests.length > totalSeats ? "add_table" : "auto_fix_seating",
    });
  }

  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;

  return {
    issues,
    tableIssues,
    tableStatus,
    errorCount,
    warningCount,
    unseatedGuestIds,
    hasContradiction,
  };
}

/** Backwards-compatible wrapper used by lightweight callers. */
export function auditAllTables(
  assignment: Record<string, string[]>,
  hall: HallLayout,
  relationships: Relationship[],
  guests: Guest[] = []
): Record<string, TableConflictStatus> {
  return auditHallDetailed(assignment, hall, guests, relationships).tableStatus;
}

// ---------------------------------------------------------------------------
// Fast Client-Side Block Builder + Smart Draft + Auto-Conflict Resolver
// ---------------------------------------------------------------------------
interface LocalBlock {
  idx: number;
  members: Guest[];
  size: number;
  hasElderly: boolean;
  needsGround: boolean;
  needsFood: boolean;
  familyGroup: string;
  pinnedTableIdx: number;
}

interface BlockEdge {
  other: number;
  type: Relationship["type"];
  weight: number;
}

function buildLocalBlocks(
  guests: Guest[],
  relationships: Relationship[],
  hall: HallLayout,
  pinnedAssignment?: Record<string, string[]>
) {
  const maxTableCap = Math.max(1, ...hall.tables.map((t) => t.capacity));
  const tableIdxById = new Map(hall.tables.map((t, i) => [t.id, i]));
  const pinnedTableByGuest = new Map<string, number>();

  if (pinnedAssignment) {
    for (const [tId, ids] of Object.entries(pinnedAssignment)) {
      const ti = tableIdxById.get(tId);
      if (ti === undefined) continue;
      for (const gid of ids) pinnedTableByGuest.set(gid, ti);
    }
  }

  const { uf } = buildFevicolUF(guests);
  const rawComps = new Map<number, Guest[]>();
  for (let i = 0; i < guests.length; i++) {
    const root = uf.find(i);
    if (!rawComps.has(root)) rawComps.set(root, []);
    rawComps.get(root)!.push(guests[i]);
  }

  const blocks: LocalBlock[] = [];
  const blockIdxByGuest = new Map<string, number>();

  const pushChunk = (chunk: Guest[], pinnedTableIdx: number) => {
    const idx = blocks.length;
    for (const m of chunk) blockIdxByGuest.set(m.id, idx);
    blocks.push({
      idx,
      members: chunk,
      size: chunk.length,
      hasElderly: chunk.some((m) => m.ageGroup === "elderly"),
      needsGround: chunk.some(
        (m) => m.needs.includes("wheelchair") || m.needs.includes("easy_exit")
      ),
      needsFood: chunk.some((m) => m.needs.includes("near_food")),
      familyGroup: chunk[0]?.familyGroup ?? "General",
      pinnedTableIdx,
    });
  };

  for (const members of rawComps.values()) {
    // Isolate pinned subsets if a user manually pinned part of a group
    const byPin = new Map<number, Guest[]>();
    for (const m of members) {
      const pt = pinnedTableByGuest.get(m.id) ?? -1;
      if (!byPin.has(pt)) byPin.set(pt, []);
      byPin.get(pt)!.push(m);
    }

    for (const [pt, subset] of byPin.entries()) {
      if (subset.length <= maxTableCap) {
        pushChunk(subset, pt);
      } else {
        // Split oversized joint family while keeping linked parent+kid sub-units together
        const subUf = new UnionFind(subset.length);
        const sIdx = new Map(subset.map((m, i) => [m.id, i]));
        subset.forEach((m, i) => {
          if (m.mustSitWith && sIdx.has(m.mustSitWith)) {
            subUf.union(i, sIdx.get(m.mustSitWith)!);
          }
        });
        const units = new Map<number, Guest[]>();
        subset.forEach((m, i) => {
          const r = subUf.find(i);
          if (!units.has(r)) units.set(r, []);
          units.get(r)!.push(m);
        });
        const chunks: Guest[][] = [];
        for (const u of [...units.values()].sort((a, b) => b.length - a.length)) {
          const fit = chunks.find((c) => c.length + u.length <= maxTableCap);
          if (fit) fit.push(...u);
          else if (u.length <= maxTableCap) chunks.push([...u]);
          else {
            for (let i = 0; i < u.length; i += maxTableCap) {
              chunks.push(u.slice(i, i + maxTableCap));
            }
          }
        }
        for (const ch of chunks) pushChunk(ch, pt);
      }
    }
  }

  const adj: BlockEdge[][] = Array.from({ length: blocks.length }, () => []);
  for (const rel of relationships) {
    const ba = blockIdxByGuest.get(rel.a);
    const bb = blockIdxByGuest.get(rel.b);
    if (ba === undefined || bb === undefined || ba === bb) continue;
    const w = rel.weight ?? 1;
    adj[ba].push({ other: bb, type: rel.type, weight: w });
    adj[bb].push({ other: ba, type: rel.type, weight: w });
  }

  return { blocks, blockIdxByGuest, adj };
}

function buildDistMatrix(hall: HallLayout): number[][] {
  const n = hall.tables.length;
  const dist = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = Math.hypot(
        hall.tables[i].x - hall.tables[j].x,
        hall.tables[i].y - hall.tables[j].y
      );
      dist[i][j] = d;
      dist[j][i] = d;
    }
  }
  return dist;
}

function blockTableAssignmentToMap(
  blocks: LocalBlock[],
  bTable: number[],
  hall: HallLayout
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of hall.tables) out[t.id] = [];
  for (let bi = 0; bi < blocks.length; bi++) {
    const tIdx = bTable[bi];
    const t = hall.tables[tIdx];
    if (!t) continue;
    for (const m of blocks[bi].members) out[t.id].push(m.id);
  }
  return out;
}

/**
 * Generates a clean, conflict-free initial seating plan using Fevicol blocks
 * (Elders -> High Drama -> Big Families -> Singles), respecting any pinned tables.
 */
export function buildSmartInitialMap(
  hall: HallLayout,
  guests: Guest[],
  relationships: Relationship[],
  pinnedAssignment?: Record<string, string[]>
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of hall.tables) out[t.id] = [];
  if (hall.tables.length === 0 || guests.length === 0) return out;

  const { blocks, adj } = buildLocalBlocks(guests, relationships, hall, pinnedAssignment);
  const nT = hall.tables.length;
  const dist = buildDistMatrix(hall);
  const pinnedSet = new Set<number>();
  if (pinnedAssignment) {
    hall.tables.forEach((t, i) => {
      if (pinnedAssignment[t.id]) pinnedSet.add(i);
    });
  }

  const used = new Array<number>(nT).fill(0);
  const bTable = new Array<number>(blocks.length).fill(-1);

  const unpinnedOrder: number[] = [];
  for (const b of blocks) {
    if (b.pinnedTableIdx >= 0) {
      bTable[b.idx] = b.pinnedTableIdx;
      used[b.pinnedTableIdx] += b.size;
    } else {
      unpinnedOrder.push(b.idx);
    }
  }

  unpinnedOrder.sort((a, b) => {
    const ba = blocks[a];
    const bb = blocks[b];
    const da = adj[a].reduce((s, e) => s + (e.type === "HARD_GRUDGE" || e.type === "EXTREME_GRUDGE" ? 2 : 1), 0);
    const db = adj[b].reduce((s, e) => s + (e.type === "HARD_GRUDGE" || e.type === "EXTREME_GRUDGE" ? 2 : 1), 0);
    const tierA = ba.hasElderly || ba.needsGround || ba.needsFood ? 0 : da > 0 ? 1 : ba.size >= 3 ? 2 : 3;
    const tierB = bb.hasElderly || bb.needsGround || bb.needsFood ? 0 : db > 0 ? 1 : bb.size >= 3 ? 2 : 3;
    if (tierA !== tierB) return tierA - tierB;
    if (ba.size !== bb.size) return bb.size - ba.size;
    return db - da;
  });

  for (const bi of unpinnedOrder) {
    const blk = blocks[bi];
    let bestT = -1;
    let bestCost = Infinity;

    for (let ti = 0; ti < nT; ti++) {
      if (pinnedSet.has(ti)) continue;
      const tbl = hall.tables[ti];
      if (used[ti] + blk.size > tbl.capacity) continue;

      let cost = 0;
      const hasGround = tbl.tags.includes("ground") || tbl.tags.includes("easy_exit");
      if (blk.needsGround && !hasGround) cost += 25_000;
      if (blk.hasElderly || blk.needsFood) {
        const d = getDistances(tbl.x, tbl.y, hall);
        if (d.food > 8) cost += (d.food - 8) * 15;
        if (d.dj < 14) cost += (14 - d.dj) * 30;
      }

      for (const e of adj[bi]) {
        const ot = bTable[e.other];
        if (ot < 0) continue;
        if (ot === ti) {
          if (e.type === "HARD_GRUDGE") cost += 100_000;
          else if (e.type === "EXTREME_GRUDGE") cost += 110_000;
          else if (e.type === "SOFT_GRUDGE") cost += 500 * e.weight;
          else if (e.type === "BEST_FRIENDS") cost -= 30 * e.weight;
        } else if (e.type === "EXTREME_GRUDGE" && dist[ti][ot] <= EXTREME_RADIUS_M) {
          cost += 10_000;
        }
      }

      // Mild fit preference to prevent leaving awkward 1-seat holes
      if (tbl.capacity - (used[ti] + blk.size) === 1) cost += 8;

      if (cost < bestCost) {
        bestCost = cost;
        bestT = ti;
      }
    }

    if (bestT < 0) {
      // Fallback: pick least-full unpinned table
      let bestFree = -Infinity;
      for (let ti = 0; ti < nT; ti++) {
        if (pinnedSet.has(ti)) continue;
        const free = hall.tables[ti].capacity - used[ti];
        if (free > bestFree) {
          bestFree = free;
          bestT = ti;
        }
      }
      if (bestT < 0) bestT = 0;
    }

    bTable[bi] = bestT;
    used[bestT] += blk.size;
  }

  return blockTableAssignmentToMap(blocks, bTable, hall);
}

/**
 * Deterministic one-click Conflict Auto-Resolver.
 * First attempts minimal targeted shifts/swaps preserving existing layout;
 * if hard/capacity conflicts remain, runs a pinned-respecting smart rebuild.
 */
export function autoResolveConflicts(
  currentAssignment: Record<string, string[]>,
  hall: HallLayout,
  guests: Guest[],
  relationships: Relationship[],
  pinnedTableIds: Set<string>,
  targetTableId?: string
): AutoResolveResult {
  const before = auditHallDetailed(currentAssignment, hall, guests, relationships);
  if (guests.length === 0 || hall.tables.length === 0) {
    return {
      assignment: currentAssignment,
      fixedCount: 0,
      beforeErrors: before.errorCount,
      afterErrors: before.errorCount,
      afterWarnings: before.warningCount,
      blockedByPins: [],
      summary: "Nothing to resolve.",
    };
  }

  // Build pinned snapshot (if user explicitly clicks Auto-Fix on a pinned table, allow fixing it)
  const effectivePins = new Set(pinnedTableIds);
  if (targetTableId) effectivePins.delete(targetTableId);

  const pinnedAssignment: Record<string, string[]> = {};
  effectivePins.forEach((tid) => {
    if (currentAssignment[tid]) pinnedAssignment[tid] = currentAssignment[tid];
  });

  const { blocks, adj } = buildLocalBlocks(guests, relationships, hall, pinnedAssignment);
  const nT = hall.tables.length;
  const dist = buildDistMatrix(hall);
  const tableIdxById = new Map(hall.tables.map((t, i) => [t.id, i]));
  const guestTableCur = buildGuestTableMap(currentAssignment);
  const pinnedIndices = new Set<number>();
  effectivePins.forEach((tid) => {
    const ti = tableIdxById.get(tid);
    if (ti !== undefined) pinnedIndices.add(ti);
  });

  const used = new Array<number>(nT).fill(0);
  const bTable = new Array<number>(blocks.length).fill(0);

  for (const blk of blocks) {
    if (blk.pinnedTableIdx >= 0) {
      bTable[blk.idx] = blk.pinnedTableIdx;
      used[blk.pinnedTableIdx] += blk.size;
      continue;
    }
    const votes = new Map<number, number>();
    for (const m of blk.members) {
      const tid = guestTableCur.get(m.id);
      const ti = tid ? tableIdxById.get(tid) : undefined;
      if (ti !== undefined && !pinnedIndices.has(ti)) {
        votes.set(ti, (votes.get(ti) ?? 0) + 1);
      }
    }
    let chosen = -1;
    if (votes.size > 0) {
      chosen = [...votes.entries()].sort(
        (a, b) =>
          b[1] - a[1] ||
          hall.tables[b[0]].capacity - used[b[0]] - (hall.tables[a[0]].capacity - used[a[0]])
      )[0][0];
    } else {
      let maxFree = -Infinity;
      for (let ti = 0; ti < nT; ti++) {
        if (pinnedIndices.has(ti)) continue;
        const free = hall.tables[ti].capacity - used[ti];
        if (free > maxFree) {
          maxFree = free;
          chosen = ti;
        }
      }
      if (chosen < 0) chosen = 0;
    }
    bTable[blk.idx] = chosen;
    used[chosen] += blk.size;
  }

  const ovPen = (ti: number, u: number) => Math.max(0, u - hall.tables[ti].capacity) * 500_000;

  const unaryCost = (bi: number, ti: number) => {
    const blk = blocks[bi];
    const tbl = hall.tables[ti];
    let c = 0;
    const hasGround = tbl.tags.includes("ground") || tbl.tags.includes("easy_exit");
    if (blk.needsGround && !hasGround) c += 25_000;
    if (blk.hasElderly || blk.needsFood) {
      const d = getDistances(tbl.x, tbl.y, hall);
      if (d.food > ELDERLY_FOOD_WARN_M) c += (d.food - ELDERLY_FOOD_WARN_M) * 20;
      else if (d.food > 8) c += (d.food - 8) * 6;
      if (d.dj < ELDERLY_DJ_WARN_M) c += (ELDERLY_DJ_WARN_M - d.dj) * 40;
    }
    return c;
  };

  const edgeCost = (kind: Relationship["type"], w: number, t1: number, t2: number) => {
    if (kind === "HARD_GRUDGE") return t1 === t2 ? 100_000 : 0;
    if (kind === "EXTREME_GRUDGE") {
      if (t1 === t2) return 110_000;
      return dist[t1][t2] <= EXTREME_RADIUS_M ? 10_000 : 0;
    }
    if (kind === "SOFT_GRUDGE") return t1 === t2 ? 500 * w : 0;
    if (kind === "BEST_FRIENDS") return t1 === t2 ? -30 * w : 0;
    return 0;
  };

  const localScore = (moved: number[], tablesTouched: number[]) => {
    const movedSet = new Set(moved);
    let c = 0;
    for (const b of moved) {
      c += unaryCost(b, bTable[b]);
      for (const e of adj[b]) {
        if (!movedSet.has(e.other) || b < e.other) {
          c += edgeCost(e.type, e.weight, bTable[b], bTable[e.other]);
        }
      }
    }
    for (const ti of tablesTouched) c += ovPen(ti, used[ti]);
    return c;
  };

  const targetIdx = targetTableId ? tableIdxById.get(targetTableId) : undefined;

  // Up to 5 fast targeted repair passes (shifts + swaps on conflicted blocks)
  for (let pass = 0; pass < 5; pass++) {
    let changed = 0;
    const order = blocks
      .filter((b) => b.pinnedTableIdx < 0)
      .sort((a, b) => {
        const ta = targetIdx !== undefined && bTable[a.idx] === targetIdx ? 0 : 1;
        const tb = targetIdx !== undefined && bTable[b.idx] === targetIdx ? 0 : 1;
        return ta - tb;
      });

    for (const blk of order) {
      const b1 = blk.idx;
      const t1 = bTable[b1];
      const curLoadPenalty = ovPen(t1, used[t1]);
      let curEdgeAndUnary = unaryCost(b1, t1);
      for (const e of adj[b1]) curEdgeAndUnary += edgeCost(e.type, e.weight, t1, bTable[e.other]);
      if (curLoadPenalty === 0 && curEdgeAndUnary <= 0) continue;

      let bestDelta = -0.001;
      let bestMove: { kind: "shift"; t2: number } | { kind: "swap"; b2: number } | null = null;

      // Try Shift b1 -> t2
      for (let t2 = 0; tiSafe(t2, nT); t2++) {
        if (t2 === t1 || pinnedIndices.has(t2)) continue;
        if (used[t2] + blk.size > hall.tables[t2].capacity && used[t1] <= hall.tables[t1].capacity) {
          continue;
        }
        const oldS = localScore([b1], [t1, t2]);
        bTable[b1] = t2;
        used[t1] -= blk.size;
        used[t2] += blk.size;
        const newS = localScore([b1], [t1, t2]);
        bTable[b1] = t1;
        used[t1] += blk.size;
        used[t2] -= blk.size;
        if (newS - oldS < bestDelta) {
          bestDelta = newS - oldS;
          bestMove = { kind: "shift", t2 };
        }
      }

      // Try Swap b1 <-> b2
      for (const other of blocks) {
        const b2 = other.idx;
        if (b2 === b1 || other.pinnedTableIdx >= 0) continue;
        const t2 = bTable[b2];
        if (t2 === t1 || pinnedIndices.has(t2)) continue;

        const oldOv = ovPen(t1, used[t1]) + ovPen(t2, used[t2]);
        const newU1 = used[t1] - blk.size + other.size;
        const newU2 = used[t2] - other.size + blk.size;
        if (ovPen(t1, newU1) + ovPen(t2, newU2) > oldOv) continue;

        const oldS = localScore([b1, b2], [t1, t2]);
        bTable[b1] = t2;
        bTable[b2] = t1;
        used[t1] = newU1;
        used[t2] = newU2;
        const newS = localScore([b1, b2], [t1, t2]);
        bTable[b1] = t1;
        bTable[b2] = t2;
        used[t1] = used[t1] - other.size + blk.size;
        used[t2] = used[t2] - blk.size + other.size;

        if (newS - oldS < bestDelta) {
          bestDelta = newS - oldS;
          bestMove = { kind: "swap", b2 };
        }
      }

      if (bestMove) {
        if (bestMove.kind === "shift") {
          const t2 = bestMove.t2;
          bTable[b1] = t2;
          used[t1] -= blk.size;
          used[t2] += blk.size;
        } else {
          const b2 = bestMove.b2;
          const t2 = bTable[b2];
          const sz2 = blocks[b2].size;
          bTable[b1] = t2;
          bTable[b2] = t1;
          used[t1] = used[t1] - blk.size + sz2;
          used[t2] = used[t2] - sz2 + blk.size;
        }
        changed++;
      }
    }

    if (changed === 0) break;
  }

  let candidate = blockTableAssignmentToMap(blocks, bTable, hall);
  let after = auditHallDetailed(candidate, hall, guests, relationships);

  // If targeted repair still left seating errors (e.g. severe fragmentation on a 400/400 hall),
  // fall back to a full smart rebuild over the unpinned blocks and keep whichever is cleaner!
  const remainingSeatingErrors = after.issues.filter(
    (i) => i.severity === "error" && i.kind !== "TABLE_OVERLAP" && i.kind !== "CONTRADICTION"
  ).length;

  if (remainingSeatingErrors > 0) {
    const rebuilt = buildSmartInitialMap(hall, guests, relationships, pinnedAssignment);
    const rebuiltAudit = auditHallDetailed(rebuilt, hall, guests, relationships);
    if (
      rebuiltAudit.errorCount < after.errorCount ||
      (rebuiltAudit.errorCount === after.errorCount && rebuiltAudit.warningCount < after.warningCount)
    ) {
      candidate = rebuilt;
      after = rebuiltAudit;
    }
  }

  const blockedByPins = Array.from(
    new Set(
      after.issues
        .filter((i) => i.severity === "error")
        .flatMap((i) => i.tableIds)
        .filter((tid) => effectivePins.has(tid))
    )
  );

  const fixedCount = Math.max(0, before.errorCount - after.errorCount);
  let summary =
    after.errorCount === 0
      ? after.warningCount === 0
        ? `Resolved all ${before.errorCount} conflict(s) — 0 errors, 0 warnings!`
        : `Resolved ${fixedCount} hard conflict(s) — ${after.warningCount} soft warning(s) left.`
      : `Fixed ${fixedCount} conflict(s); ${after.errorCount} remain.`;

  if (blockedByPins.length > 0) {
    summary += ` Unlock pinned table(s) ${blockedByPins.join(", ")} to resolve the rest.`;
  }
  if (after.hasContradiction) {
    summary += " Remove contradictory rule(s) in Conflict Center.";
  }

  return {
    assignment: candidate,
    fixedCount,
    beforeErrors: before.errorCount,
    afterErrors: after.errorCount,
    afterWarnings: after.warningCount,
    blockedByPins,
    summary,
  };
}

function tiSafe(i: number, max: number) {
  return i < max;
}