import type { Guest, HallLayout, Relationship } from "../../amplify/functions/shared/types";

export interface DragFeedback {
  ok: boolean;
  deltaScore: number; // Positive = happier, negative = conflict introduced
  messages: string[];
}

export interface TableConflictStatus {
  hasHardConflict: boolean;
  hasExtremeConflict: boolean;
  hasSoftConflict: boolean;
  overCapacity: boolean;
}

/**
 * Instant browser-side "What-If" checker executed on every drag-and-drop hover/drop
 * so tables turn green or red immediately without waiting for the cloud.
 */
export function evaluateGuestMove(
  guestId: string,
  targetTableId: string,
  currentAssignment: Record<string, string[]>,
  hall: HallLayout,
  guests: Guest[],
  relationships: Relationship[]
): DragFeedback {
  const guestById = new Map(guests.map((g) => [g.id, g]));
  const tableById = new Map(hall.tables.map((t) => [t.id, t]));
  const targetTable = tableById.get(targetTableId);
  const movedGuest = guestById.get(guestId);
  if (!targetTable || !movedGuest) {
    return { ok: false, deltaScore: -1000, messages: ["Invalid table or guest."] };
  }

  const targetOccupants = (currentAssignment[targetTableId] ?? []).filter((id) => id !== guestId);
  const messages: string[] = [];
  let ok = true;
  let deltaScore = 0;

  // 1. Capacity check
  if (targetOccupants.length + 1 > targetTable.capacity) {
    ok = false;
    deltaScore -= 500;
    messages.push(`${targetTableId} is full (${targetOccupants.length}/${targetTable.capacity}).`);
  }

  // Build reverse index guest -> tableId
  const guestTable = new Map<string, string>();
  for (const [tId, ids] of Object.entries(currentAssignment)) {
    for (const id of ids) guestTable.set(id, tId);
  }

  // 2. Check relationships against everyone at target & nearby tables
  for (const rel of relationships) {
    const otherId = rel.a === guestId ? rel.b : rel.b === guestId ? rel.a : null;
    if (!otherId) continue;
    const other = guestById.get(otherId);
    const otherTableId = guestTable.get(otherId);
    if (!other || !otherTableId) continue;

    const otherTable = tableById.get(otherTableId)!;
    const distM =
      otherTableId === targetTableId
        ? 0
        : Math.hypot(targetTable.x - otherTable.x, targetTable.y - otherTable.y);

    if (rel.type === "HARD_GRUDGE" && otherTableId === targetTableId) {
      ok = false;
      deltaScore -= 1000;
      messages.push(`Careful! ${other.name} (Hard Grudge: ${rel.note ?? "conflict"}) is at ${targetTableId}!`);
    } else if (rel.type === "EXTREME_GRUDGE" && distM <= 8.0) {
      ok = false;
      deltaScore -= 800;
      messages.push(`No-Eye-Contact breach! ${other.name} is ${distM.toFixed(1)}m away (${otherTableId}).`);
    } else if (rel.type === "SOFT_GRUDGE" && otherTableId === targetTableId) {
      deltaScore -= 15;
      messages.push(`Awkward vibe: ${other.name} is at ${targetTableId}.`);
    } else if (rel.type === "BEST_FRIENDS" && otherTableId === targetTableId) {
      deltaScore += 30;
      messages.push(`Happy move! Seated with friend ${other.name} (+30 Happiness).`);
    }
  }

  // 3. Warn if splitting a couple or parent-child Fevicol pair
  if (movedGuest.coupleWith && guestTable.get(movedGuest.coupleWith) !== targetTableId) {
    const partner = guestById.get(movedGuest.coupleWith);
    if (partner) {
      deltaScore -= 200;
      messages.push(`Fevicol alert: splits couple from ${partner.name}.`);
    }
  }
  if (movedGuest.mustSitWith && guestTable.get(movedGuest.mustSitWith) !== targetTableId) {
    const parent = guestById.get(movedGuest.mustSitWith);
    if (parent) {
      ok = false;
      deltaScore -= 500;
      messages.push(`Must sit with ${parent.name}!`);
    }
  }

  // 4. Accessibility & Elderly comfort checks
  if (
    (movedGuest.needs.includes("wheelchair") || movedGuest.needs.includes("easy_exit")) &&
    !(targetTable.tags.includes("ground") || targetTable.tags.includes("easy_exit"))
  ) {
    deltaScore -= 250;
    messages.push(`${targetTableId} is not tagged easy_exit/ground.`);
  }
  if (movedGuest.ageGroup === "elderly") {
    const djDist = Math.hypot(targetTable.x - hall.zones.dj.x, targetTable.y - hall.zones.dj.y);
    if (djDist < 12) {
      deltaScore -= 20;
      messages.push(`Loud spot: ${targetTableId} is ${djDist.toFixed(1)}m from the DJ.`);
    }
  }

  if (messages.length === 0) {
    messages.push(`All clear! Moved ${movedGuest.name} to ${targetTableId}.`);
  }
  return { ok, deltaScore, messages };
}

/** Audits every table in the current layout so the SVG map can color conflicts live. */
export function auditAllTables(
  assignment: Record<string, string[]>,
  hall: HallLayout,
  relationships: Relationship[]
): Record<string, TableConflictStatus> {
  const status: Record<string, TableConflictStatus> = {};
  const tableById = new Map(hall.tables.map((t) => [t.id, t]));
  const guestTable = new Map<string, string>();

  for (const t of hall.tables) {
    const occ = assignment[t.id] ?? [];
    status[t.id] = {
      hasHardConflict: false,
      hasExtremeConflict: false,
      hasSoftConflict: false,
      overCapacity: occ.length > t.capacity,
    };
    for (const gid of occ) guestTable.set(gid, t.id);
  }

  for (const rel of relationships) {
    const ta = guestTable.get(rel.a);
    const tb = guestTable.get(rel.b);
    if (!ta || !tb) continue;
    const tA = tableById.get(ta)!;
    const tB = tableById.get(tb)!;
    const distM = ta === tb ? 0 : Math.hypot(tA.x - tB.x, tA.y - tB.y);

    if (rel.type === "HARD_GRUDGE" && ta === tb) {
      status[ta].hasHardConflict = true;
    } else if (rel.type === "EXTREME_GRUDGE" && distM <= 8.0) {
      status[ta].hasExtremeConflict = true;
      status[tb].hasExtremeConflict = true;
    } else if (rel.type === "SOFT_GRUDGE" && ta === tb) {
      status[ta].hasSoftConflict = true;
    }
  }
  return status;
}