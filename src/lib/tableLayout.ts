import type { Guest, HallLayout, TableDef } from "../../amplify/functions/shared/types";

export type LayoutPreset = "smart" | "banquet" | "u_shape";

// Visual & physical banquet dimensions (in meters)
export const TABLE_RADIUS_M = 1.24;
export const MIN_TABLE_SPACING_M = 2.85; // center-to-center (~0.6m+ walkway gap)

export interface ZoneDistances {
  food: number;
  stage: number;
  dj: number;
  exit: number;
}

export interface PlacementCheck {
  valid: boolean;
  reason?: string;
  nearestTableId?: string;
  nearestDistM?: number;
}

export interface SmartPlacementResult {
  x: number;
  y: number;
  distances: ZoneDistances;
  alignedToGrid: boolean;
  isTight: boolean;
  note: string;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Calculates straight-line distances (in meters) from (x, y) to all 4 hall zones. */
export function getDistances(x: number, y: number, hall: HallLayout): ZoneDistances {
  const { food, stage, dj, exit } = hall.zones;
  return {
    food: round1(Math.hypot(x - food.x, y - food.y)),
    stage: round1(Math.hypot(x - stage.x, y - stage.y)),
    dj: round1(Math.hypot(x - dj.x, y - dj.y)),
    exit: round1(Math.hypot(x - exit.x, y - exit.y)),
  };
}

/** Automatically assigns zone tags based on a table's physical (x, y) position. */
export function deriveTagsFromPosition(x: number, y: number, hall: HallLayout): string[] {
  const d = getDistances(x, y, hall);
  const tags: string[] = [];
  if (d.food <= 12.5) tags.push("near_food");
  if (d.dj >= 18.0) tags.push("quiet");
  if (d.dj <= 11.0) {
    tags.push("near_dj");
    tags.push("young_vibe");
  }
  if (d.exit <= 14.5 || y >= hall.hall.height - 5.5) {
    tags.push("easy_exit");
    tags.push("ground");
  }
  return tags;
}

/** Returns a clearance error message if (x, y) collides with walls or venue zones. */
export function getZoneClearanceError(x: number, y: number, hall: HallLayout): string | null {
  const { width: W, height: H } = hall.hall;
  const { food, stage, dj, exit } = hall.zones;

  if (x < 2.2 || x > W - 2.2 || y < 2.2 || y > H - 2.2) {
    return "Too close to hall wall (keep at least 2.2m margin).";
  }
  // Mandap / Stage wide front footprint
  if (Math.abs(x - stage.x) < 5.5 && Math.abs(y - stage.y) < 3.6) {
    return "Overlaps the Mandap / Stage area.";
  }
  // Food Buffet counter footprint on right wall
  if (Math.abs(x - food.x) < 3.9 && Math.abs(y - food.y) < 4.8) {
    return "Overlaps the Food Buffet station.";
  }
  // DJ Booth footprint
  if (Math.hypot(x - dj.x, y - dj.y) < 4.1) {
    return "Overlaps the DJ / Speakers zone.";
  }
  // Exit / Washroom corridor
  if (Math.hypot(x - exit.x, y - exit.y) < 3.8) {
    return "Blocks the Exit / Washroom path.";
  }
  return null;
}

/** Checks both zone clearances and table-to-table overlap for a candidate position. */
export function checkTablePlacement(
  x: number,
  y: number,
  tableId: string | null,
  hall: HallLayout,
  minSpacing = MIN_TABLE_SPACING_M
): PlacementCheck {
  const zoneErr = getZoneClearanceError(x, y, hall);
  let nearestTableId: string | undefined;
  let nearestDistM = Infinity;

  for (const t of hall.tables) {
    if (tableId && t.id === tableId) continue;
    const d = Math.hypot(x - t.x, y - t.y);
    if (d < nearestDistM) {
      nearestDistM = d;
      nearestTableId = t.id;
    }
  }

  if (zoneErr) {
    return {
      valid: false,
      reason: zoneErr,
      nearestTableId,
      nearestDistM: nearestDistM < Infinity ? round2(nearestDistM) : undefined,
    };
  }
  if (nearestDistM < minSpacing) {
    return {
      valid: false,
      reason: `Overlaps ${nearestTableId} (${round2(nearestDistM)}m apart; need >= ${minSpacing}m).`,
      nearestTableId,
      nearestDistM: round2(nearestDistM),
    };
  }
  return {
    valid: true,
    nearestTableId,
    nearestDistM: nearestDistM < Infinity ? round2(nearestDistM) : undefined,
  };
}

/** Lower score = better match for the table's preference tags. */
function scoreSlotForTags(x: number, y: number, tags: Set<string>, hall: HallLayout): number {
  const d = getDistances(x, y, hall);
  let score = 0;

  if (tags.has("near_food")) score += d.food * 3.2;
  if (tags.has("near_dj") || tags.has("young_vibe")) score += d.dj * 3.2;
  if (tags.has("quiet")) score -= d.dj * 1.45;
  if (tags.has("easy_exit") || tags.has("ground")) score += d.exit * 1.9;

  // Conflicting preferences gently compromise near the calm middle-front
  if (tags.size === 0) {
    score += d.stage * 0.85 + Math.abs(x - hall.hall.width / 2) * 0.25;
  } else if (tags.has("near_food") && tags.has("quiet")) {
    score += Math.max(0, 18 - d.dj) * 1.6;
  }
  return score;
}

/** Priority order so the most location-sensitive tables get prime spots first. */
function tablePriority(tags: Set<string>): number {
  if (tags.has("near_food") && (tags.has("easy_exit") || tags.has("ground"))) return 0;
  if (tags.has("near_food")) return 1;
  if (tags.has("near_dj") || tags.has("young_vibe")) return 2;
  if (tags.has("easy_exit") || tags.has("ground")) return 3;
  if (tags.has("quiet")) return 4;
  return 5;
}

/** Generates neat, non-overlapping candidate table coordinates for a given preset. */
export function buildPresetSlots(hall: HallLayout, preset: LayoutPreset): Array<{ x: number; y: number }> {
  const { width: W, height: H } = hall.hall;
  const cx = hall.zones.stage.x;
  const cy = hall.zones.stage.y;
  const slots: Array<{ x: number; y: number }> = [];

  if (preset === "u_shape") {
    // Curved concentric arcs centered around the Mandap / Stage
    const radii = [7.8, 11.1, 14.4, 17.7, 21.0, 24.3, 27.6, 30.9];
    for (const r of radii) {
      const arcLen = r * ((150 * Math.PI) / 180);
      const count = Math.max(4, Math.floor(arcLen / 3.15));
      for (let i = 0; i < count; i++) {
        const angDeg = 15 + (150 * i) / Math.max(1, count - 1);
        const rad = (angDeg * Math.PI) / 180;
        const x = round2(cx + r * Math.cos(rad));
        const y = round2(cy + r * Math.sin(rad));
        if (
          !getZoneClearanceError(x, y, hall) &&
          slots.every((p) => Math.hypot(x - p.x, y - p.y) >= 3.0)
        ) {
          slots.push({ x, y });
        }
      }
    }
    return slots;
  }

  // Rectangular ballroom grid (smart preset leaves a grand red-carpet central aisle!)
  const stepX = 3.12;
  const stepY = 3.25;
  for (let y = 3.2; y <= H - 2.3; y += stepY) {
    for (let x = 2.5; x <= W - 2.3; x += stepX) {
      if (preset === "smart" && Math.abs(x - W / 2) < 1.3 && y < H - 7.5) {
        continue; // Central Mandap aisle
      }
      const rx = round2(x);
      const ry = round2(y);
      if (!getZoneClearanceError(rx, ry, hall)) {
        slots.push({ x: rx, y: ry });
      }
    }
  }
  return slots;
}

/**
 * Infers effective preference tags for a table from its own tags PLUS seated guests
 * (so tables holding elderly/wheelchair guests stay near Food/Exit away from the DJ).
 */
function getEffectiveTags(
  table: TableDef,
  occupantIds: string[] | undefined,
  guestById: Map<string, Guest>
): Set<string> {
  const tags = new Set(table.tags);
  if (!occupantIds?.length) return tags;

  let hasElderly = false;
  let hasWheelchair = false;
  for (const gid of occupantIds) {
    const g = guestById.get(gid);
    if (!g) continue;
    if (g.ageGroup === "elderly" || g.needs.includes("near_food")) hasElderly = true;
    if (g.needs.includes("wheelchair") || g.needs.includes("easy_exit")) hasWheelchair = true;
    if (g.needs.includes("quiet")) tags.add("quiet");
  }
  if (hasElderly) {
    tags.add("near_food");
    tags.add("quiet");
  }
  if (hasWheelchair) {
    tags.add("easy_exit");
    tags.add("ground");
  }
  return tags;
}

/**
 * Repositions ALL tables inside the hall cleanly with zero overlaps,
 * grouping tables into the zones that match their preference tags & seated guests.
 */
export function autoArrangeTablesByPreferences(
  hall: HallLayout,
  preset: LayoutPreset,
  assignment?: Record<string, string[]>,
  guests?: Guest[]
): HallLayout {
  const guestById = new Map((guests ?? []).map((g) => [g.id, g]));
  let slots = buildPresetSlots(hall, preset);

  // If the user has added more tables than the preset holds, fall back to denser grid slots
  if (slots.length < hall.tables.length) {
    const { width: W, height: H } = hall.hall;
    const dense: Array<{ x: number; y: number }> = [];
    for (let y = 2.4; y <= H - 2.2; y += 2.75) {
      for (let x = 2.4; x <= W - 2.2; x += 2.75) {
        if (!getZoneClearanceError(x, y, hall)) {
          dense.push({ x: round2(x), y: round2(y) });
        }
      }
    }
    slots = dense.length >= hall.tables.length ? dense : slots;
  }

  const effectiveById = new Map<string, Set<string>>();
  for (const t of hall.tables) {
    effectiveById.set(t.id, getEffectiveTags(t, assignment?.[t.id], guestById));
  }

  const ordered = [...hall.tables].sort((a, b) => {
    const pa = tablePriority(effectiveById.get(a.id)!);
    const pb = tablePriority(effectiveById.get(b.id)!);
    if (pa !== pb) return pa - pb;
    // Preserve natural T1..T50 order within the same priority tier
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });

  const available = [...slots];
  const nextCoords = new Map<string, { x: number; y: number }>();

  for (const t of ordered) {
    const effTags = effectiveById.get(t.id)!;
    if (available.length > 0) {
      let bestIdx = 0;
      let bestScore = Infinity;
      for (let i = 0; i < available.length; i++) {
        const s = scoreSlotForTags(available[i].x, available[i].y, effTags, hall);
        if (s < bestScore) {
          bestScore = s;
          bestIdx = i;
        }
      }
      const chosen = available.splice(bestIdx, 1)[0];
      nextCoords.set(t.id, chosen);
    } else {
      // Absolute last-resort fallback if hall holds 85+ tables
      nextCoords.set(t.id, { x: t.x, y: t.y });
    }
  }

  return {
    ...hall,
    tables: hall.tables.map((t) => {
      const pos = nextCoords.get(t.id) ?? { x: t.x, y: t.y };
      return { ...t, x: pos.x, y: pos.y };
    }),
  };
}

/**
 * Finds the best open, non-overlapping (x, y) position for a NEW table
 * (or when snapping an existing table to match updated tags).
 */
export function findSmartTablePosition(
  hall: HallLayout,
  tags: string[],
  excludeTableId?: string | null,
  preferredPreset: LayoutPreset = "smart"
): SmartPlacementResult {
  const tagSet = new Set(tags);
  const others = hall.tables.filter((t) => t.id !== excludeTableId);

  const isFree = (x: number, y: number, spacing: number) =>
    !getZoneClearanceError(x, y, hall) &&
    others.every((t) => Math.hypot(x - t.x, y - t.y) >= spacing);

  // Pass 1: try neat preset-aligned open slots first so new tables line up cleanly
  const presetSlots = buildPresetSlots(hall, preferredPreset);
  let best: { x: number; y: number; score: number } | null = null;
  for (const s of presetSlots) {
    if (!isFree(s.x, s.y, MIN_TABLE_SPACING_M)) continue;
    const sc = scoreSlotForTags(s.x, s.y, tagSet, hall);
    if (!best || sc < best.score) best = { x: s.x, y: s.y, score: sc };
  }

  if (best) {
    const distances = getDistances(best.x, best.y, hall);
    return {
      x: round1(best.x),
      y: round1(best.y),
      distances,
      alignedToGrid: true,
      isTight: false,
      note: tags.length
        ? `Aligned open slot matched to ${tags.join(", ")}.`
        : "Aligned open slot facing the center hall.",
    };
  }

  // Pass 2: fine 0.5m search anywhere inside clear hall bounds
  const { width: W, height: H } = hall.hall;
  for (const spacing of [MIN_TABLE_SPACING_M, 2.55, 2.2]) {
    let fineBest: { x: number; y: number; score: number } | null = null;
    for (let y = 2.5; y <= H - 2.5; y += 0.5) {
      for (let x = 2.5; x <= W - 2.5; x += 0.5) {
        if (!isFree(x, y, spacing)) continue;
        const sc = scoreSlotForTags(x, y, tagSet, hall);
        if (!fineBest || sc < fineBest.score) {
          fineBest = { x: round1(x), y: round1(y), score: sc };
        }
      }
    }
    if (fineBest) {
      const tight = spacing < MIN_TABLE_SPACING_M;
      return {
        x: fineBest.x,
        y: fineBest.y,
        distances: getDistances(fineBest.x, fineBest.y, hall),
        alignedToGrid: false,
        isTight: tight,
        note: tight
          ? "Hall is nearly full — placed at best tight-fit gap."
          : `Best non-overlapping spot for ${tags.length ? tags.join(", ") : "general seating"}.`,
      };
    }
  }

  // Absolute fallback: maximize distance from nearest existing table
  let maxGapPos = { x: round1(W / 2), y: round1(H / 2), gap: -1 };
  for (let y = 2.5; y <= H - 2.5; y += 1.0) {
    for (let x = 2.5; x <= W - 2.5; x += 1.0) {
      if (getZoneClearanceError(x, y, hall)) continue;
      const gap = others.reduce((m, t) => Math.min(m, Math.hypot(x - t.x, y - t.y)), Infinity);
      if (gap > maxGapPos.gap) maxGapPos = { x: round1(x), y: round1(y), gap };
    }
  }

  return {
    x: maxGapPos.x,
    y: maxGapPos.y,
    distances: getDistances(maxGapPos.x, maxGapPos.y, hall),
    alignedToGrid: false,
    isTight: true,
    note: "Hall is crowded — consider widening hall dimensions or rearranging.",
  };
}