import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Guest, HallLayout, Relationship, TableDef } from "../../amplify/functions/shared/types";
import {
  auditHallDetailed,
  evaluateGuestMove,
  type ConflictIssue,
  type DragFeedback,
} from "../lib/conflictChecker";
import {
  TABLE_RADIUS_M,
  checkTablePlacement,
  deriveTagsFromPosition,
  findSmartTablePosition,
  getDistances,
  type LayoutPreset,
} from "../lib/tableLayout";

type InteractionMode = "guests" | "tables";
type FilterKey = "all" | "elderly" | "conflicts" | "pinned" | "near_food" | "near_dj" | "open";

const ALL_TAGS = ["near_food", "quiet", "ground", "easy_exit", "near_dj", "young_vibe"] as const;

interface HallMapProps {
  hall: HallLayout;
  guests: Guest[];
  relationships: Relationship[];
  assignment: Record<string, string[]>;
  pinnedTableIds: Set<string>;
  layoutPreset: LayoutPreset;
  recentlyAddedTableId?: string | null;
  blockConflictingDrops: boolean;
  moveGroupTogether: boolean;
  onToggleBlockDrops: (v: boolean) => void;
  onToggleMoveGroup: (v: boolean) => void;
  onTogglePin: (tableId: string) => void;
  onMoveGuests: (guestIds: string[], toTableId: string) => void;
  onMoveTable: (tableId: string, x: number, y: number, syncTags: boolean) => void;
  onUpdateTableTags: (tableId: string, tags: string[]) => void;
  onAutoArrange: (preset: LayoutPreset) => void;
  onSnapTable: (tableId: string) => void;
  onAutoFixAll: () => void;
  onAutoFixTable: (tableId: string) => void;
  onRemoveRelationship: (index: number) => void;
  onUnlinkPair: (aId: string, bId: string) => void;
  onRequestAddTable: () => void;
}

const SCALE = 26;

const FAMILY_PALETTE = [
  "#38bdf8", "#34d399", "#c084fc", "#fb923c",
  "#facc15", "#f472b6", "#2dd4bf", "#818cf8",
  "#fb7185", "#a3e635",
];

function colorForFamily(family: string): string {
  let hash = 0;
  for (let i = 0; i < family.length; i++) hash = (hash * 31 + family.charCodeAt(i)) | 0;
  return FAMILY_PALETTE[Math.abs(hash) % FAMILY_PALETTE.length];
}

export const HallMap: React.FC<HallMapProps> = ({
  hall,
  guests,
  relationships,
  assignment,
  pinnedTableIds,
  layoutPreset,
  recentlyAddedTableId,
  blockConflictingDrops,
  moveGroupTogether,
  onToggleBlockDrops,
  onToggleMoveGroup,
  onTogglePin,
  onMoveGuests,
  onMoveTable,
  onUpdateTableTags,
  onAutoArrange,
  onSnapTable,
  onAutoFixAll,
  onAutoFixTable,
  onRemoveRelationship,
  onUnlinkPair,
  onRequestAddTable,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);

  const [mode, setMode] = useState<InteractionMode>("guests");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [zoom, setZoom] = useState<number>(1);
  const [autoSyncTagsOnDrag, setAutoSyncTagsOnDrag] = useState(true);
  const [showGrudgeLines, setShowGrudgeLines] = useState(true);
  const [showZoneRings, setShowZoneRings] = useState(true);
  const [showCardsGrid, setShowCardsGrid] = useState(true); // Open by default!
  const [showConflictList, setShowConflictList] = useState(false);

  const [selectedTableId, setSelectedTableId] = useState<string>(hall.tables[0]?.id ?? "");
  const [hoveredTableId, setHoveredTableId] = useState<string | null>(null);
  const [activeGuestId, setActiveGuestId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [feedback, setFeedback] = useState<DragFeedback | null>(null);
  const [blockedAttempt, setBlockedAttempt] = useState<{
    movedIds: string[];
    toTableId: string;
    reasons: string[];
  } | null>(null);

  const [dragTable, setDragTable] = useState<{ id: string; x: number; y: number } | null>(null);

  useEffect(() => {
    if (recentlyAddedTableId) setSelectedTableId(recentlyAddedTableId);
  }, [recentlyAddedTableId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveGuestId(null);
        setBlockedAttempt(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!hall.tables.some((t) => t.id === selectedTableId) && hall.tables[0]) {
      setSelectedTableId(hall.tables[0].id);
    }
  }, [hall.tables, selectedTableId]);

  const guestMap = useMemo(() => new Map(guests.map((g) => [g.id, g])), [guests]);
  const tableMap = useMemo(() => new Map(hall.tables.map((t) => [t.id, t])), [hall.tables]);

  // Complete hall-wide conflict audit
  const audit = useMemo(
    () => auditHallDetailed(assignment, hall, guests, relationships),
    [assignment, hall, guests, relationships]
  );

  const guestToTable = useMemo(() => {
    const m = new Map<string, string>();
    for (const [tId, ids] of Object.entries(assignment)) {
      for (const id of ids) m.set(id, tId);
    }
    return m;
  }, [assignment]);

  const tableMeta = useMemo(() => {
    const out: Record<string, { color: string; family: string; hasElderly: boolean; hasKid: boolean }> = {};
    for (const t of hall.tables) {
      const occ = assignment[t.id] ?? [];
      if (occ.length === 0) {
        out[t.id] = { color: "#475569", family: "Empty", hasElderly: false, hasKid: false };
        continue;
      }
      const counts = new Map<string, number>();
      let hasElderly = false;
      let hasKid = false;
      for (const gid of occ) {
        const g = guestMap.get(gid);
        if (!g) continue;
        counts.set(g.familyGroup, (counts.get(g.familyGroup) ?? 0) + 1);
        if (g.ageGroup === "elderly") hasElderly = true;
        if (g.ageGroup === "kid") hasKid = true;
      }
      const topFam = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "General";
      out[t.id] = { color: colorForFamily(topFam), family: topFam, hasElderly, hasKid };
    }
    return out;
  }, [assignment, guestMap, hall.tables]);

  // Render ALL hard & extreme grudge separation lines (no truncation)
  const grudgeLines = useMemo(() => {
    if (!showGrudgeLines) return [];
    return relationships
      .filter((r) => r.type === "EXTREME_GRUDGE" || r.type === "HARD_GRUDGE")
      .map((r, i) => {
        const ta = tableMap.get(guestToTable.get(r.a) ?? "");
        const tb = tableMap.get(guestToTable.get(r.b) ?? "");
        if (!ta || !tb) return null;
        const ax = dragTable?.id === ta.id ? dragTable.x : ta.x;
        const ay = dragTable?.id === ta.id ? dragTable.y : ta.y;
        const bx = dragTable?.id === tb.id ? dragTable.x : tb.x;
        const by = dragTable?.id === tb.id ? dragTable.y : tb.y;
        const distM = Math.hypot(ax - bx, ay - by);
        return { key: `${r.a}-${r.b}-${i}`, ax, ay, bx, by, taId: ta.id, tbId: tb.id, distM, type: r.type };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [showGrudgeLines, relationships, guestToTable, tableMap, dragTable]);

  const pointerToMeters = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const loc = pt.matrixTransform(ctm.inverse());
    const rawX = Math.round((loc.x / SCALE) * 2) / 2;
    const rawY = Math.round((loc.y / SCALE) * 2) / 2;
    return {
      x: Math.max(1.8, Math.min(hall.hall.width - 1.8, rawX)),
      y: Math.max(1.8, Math.min(hall.hall.height - 1.8, rawY)),
    };
  };

  const handlePlaceGuestAtTable = (guestId: string, tableId: string) => {
    const check = evaluateGuestMove(guestId, tableId, assignment, hall, guests, relationships, {
      moveGroup: moveGroupTogether,
      pinnedTableIds,
    });

    if (!check.ok && blockConflictingDrops) {
      setBlockedAttempt({
        movedIds: check.movedIds,
        toTableId: tableId,
        reasons: check.blockingReasons,
      });
      setFeedback(null);
      setActiveGuestId(null);
      setHoveredTableId(null);
      return;
    }

    setBlockedAttempt(null);
    setFeedback(check);
    onMoveGuests(check.movedIds, tableId);
    setSelectedTableId(tableId);
    setActiveGuestId(null);
    setHoveredTableId(null);
  };

  const handleTableClick = (t: TableDef) => {
    if (mode === "guests" && activeGuestId) {
      handlePlaceGuestAtTable(activeGuestId, t.id);
      return;
    }
    setSelectedTableId(t.id);
  };

  const handleTablePointerDown = (e: React.PointerEvent, t: TableDef) => {
    if (mode !== "tables") return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setSelectedTableId(t.id);
    setDragTable({ id: t.id, x: t.x, y: t.y });
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragTable) return;
    const pos = pointerToMeters(e.clientX, e.clientY);
    if (pos) setDragTable({ id: dragTable.id, x: pos.x, y: pos.y });
  };

  const handleSvgPointerUp = () => {
    if (!dragTable) return;
    onMoveTable(dragTable.id, dragTable.x, dragTable.y, autoSyncTagsOnDrag);
    setDragTable(null);
  };

  const isTableErrored = (tId: string) => {
    const st = audit.tableStatus[tId];
    return Boolean(
      st?.hasHardConflict ||
        st?.hasExtremeConflict ||
        st?.hasGroupSplit ||
        st?.hasAccessibilityIssue ||
        st?.hasOverlap ||
        st?.overCapacity
    );
  };

  const matchesFilter = (t: TableDef): boolean => {
    const occ = assignment[t.id] ?? [];
    const st = audit.tableStatus[t.id];
    const q = search.trim().toLowerCase();

    if (q) {
      const hitTable = t.id.toLowerCase().includes(q) || t.tags.some((tg) => tg.includes(q));
      const hitGuest = occ.some((id) => {
        const g = guestMap.get(id);
        return g?.name.toLowerCase().includes(q) || g?.familyGroup.toLowerCase().includes(q);
      });
      if (!hitTable && !hitGuest) return false;
    }

    switch (filter) {
      case "elderly":
        return tableMeta[t.id]?.hasElderly ?? false;
      case "conflicts":
        return isTableErrored(t.id) || Boolean(st?.hasSoftConflict);
      case "pinned":
        return pinnedTableIds.has(t.id);
      case "near_food":
        return t.tags.includes("near_food");
      case "near_dj":
        return t.tags.includes("near_dj") || t.tags.includes("young_vibe");
      case "open":
        return occ.length < t.capacity;
      default:
        return true;
    }
  };

  const renderIssueFixButton = (issue: ConflictIssue) => {
    if (issue.fixAction === "snap_table" && issue.tableIds[0]) {
      return (
        <button
          onClick={() => onSnapTable(issue.tableIds[0])}
          className="rounded-lg bg-rose-600/80 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 transition whitespace-nowrap"
        >
          Snap Table
        </button>
      );
    }
    if (issue.fixAction === "remove_rule" && issue.relationshipIndex !== undefined) {
      return (
        <div className="flex gap-1.5">
          <button
            onClick={() => onRemoveRelationship(issue.relationshipIndex!)}
            className="rounded-lg bg-rose-600/80 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 transition whitespace-nowrap"
          >
            Remove Rule
          </button>
          {issue.guestIds.length === 2 && (
            <button
              onClick={() => onUnlinkPair(issue.guestIds[0], issue.guestIds[1])}
              className="rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 transition whitespace-nowrap"
            >
              Unlink
            </button>
          )}
        </div>
      );
    }
    if (issue.fixAction === "add_table") {
      return (
        <button
          onClick={onRequestAddTable}
          className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 transition whitespace-nowrap"
        >
          + Add Table
        </button>
      );
    }
    if (issue.fixAction === "auto_fix_seating") {
      return (
        <button
          onClick={() => (issue.tableIds[0] ? onAutoFixTable(issue.tableIds[0]) : onAutoFixAll())}
          className="rounded-lg bg-emerald-600/85 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 transition whitespace-nowrap"
        >
          Fix
        </button>
      );
    }
    return null;
  };

  const selectedTable = tableMap.get(selectedTableId) ?? hall.tables[0];
  const selectedOcc = selectedTable ? assignment[selectedTable.id] ?? [] : [];
  const selectedDist = selectedTable ? getDistances(selectedTable.x, selectedTable.y, hall) : null;
  const selectedIssues = selectedTable ? audit.tableIssues[selectedTable.id] ?? [] : [];
  const selectedSuggestion = useMemo(
    () =>
      selectedTable
        ? findSmartTablePosition(hall, selectedTable.tags, selectedTable.id, layoutPreset)
        : null,
    [hall, selectedTable, layoutPreset]
  );

  const filteredCards = useMemo(
    () => hall.tables.filter((t) => matchesFilter(t)),
    [hall.tables, filter, search, assignment, audit, pinnedTableIds, tableMeta]
  );

  const dragCheck = dragTable ? checkTablePlacement(dragTable.x, dragTable.y, dragTable.id, hall) : null;
  const dragDist = dragTable ? getDistances(dragTable.x, dragTable.y, hall) : null;

  const vw = hall.hall.width * SCALE;
  const vh = hall.hall.height * SCALE;
  const rPx = TABLE_RADIUS_M * SCALE;

  const hoverLiveCheck =
    mode === "guests" && activeGuestId && hoveredTableId
      ? evaluateGuestMove(activeGuestId, hoveredTableId, assignment, hall, guests, relationships, {
          moveGroup: moveGroupTogether,
          pinnedTableIds,
        })
      : null;

  const hoveredTable = hoveredTableId ? tableMap.get(hoveredTableId) : null;

  return (
    <div className="space-y-5">
      {/* CONFLICT CENTER BAR (Visible whenever any conflict/warning exists!) */}
      {(audit.errorCount > 0 || audit.warningCount > 0) && (
        <div
          className={`rounded-2xl border p-4 space-y-3 ${
            audit.errorCount > 0
              ? "border-rose-500/50 bg-rose-950/35"
              : "border-amber-500/40 bg-amber-950/25"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span
                className={`inline-flex h-8 w-8 items-center justify-center rounded-xl font-bold text-sm ${
                  audit.errorCount > 0
                    ? "bg-rose-500/20 text-rose-300 border border-rose-500/40"
                    : "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                }`}
              >
                {audit.errorCount > 0 ? audit.errorCount : audit.warningCount}
              </span>
              <div>
                <div className="text-sm font-bold text-white">
                  {audit.errorCount > 0
                    ? `${audit.errorCount} Hard Conflict(s) & ${audit.warningCount} Warning(s) Detected`
                    : `${audit.warningCount} Soft Warning(s) Detected`}
                </div>
                <p className="text-xs text-slate-300">
                  Auto-Fix repairs seating, grudges, couple/kid splits, capacity overflows, and accessibility right away.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={onAutoFixAll}
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition shadow-sm"
              >
                Auto-Fix All Conflicts
              </button>
              <button
                onClick={() => setFilter("conflicts")}
                className="rounded-lg border border-slate-600 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition"
              >
                Show Conflicted Tables
              </button>
              <button
                onClick={() => setShowConflictList((v) => !v)}
                className="rounded-lg border border-slate-600 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition"
              >
                {showConflictList ? "Hide Details" : `View All (${audit.issues.length})`}
              </button>
            </div>
          </div>

          {showConflictList && (
            <div className="max-h-60 overflow-y-auto divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-slate-950/75">
              {audit.issues.map((issue) => (
                <div
                  key={issue.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <span
                      className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                        issue.severity === "error"
                          ? "bg-rose-500/20 text-rose-300 border border-rose-500/35"
                          : "bg-amber-500/20 text-amber-300 border border-amber-500/35"
                      }`}
                    >
                      {issue.kind}
                    </span>
                    <span className="text-slate-200">{issue.message}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {issue.tableIds[0] && (
                      <button
                        onClick={() => setSelectedTableId(issue.tableIds[0])}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:border-indigo-400 hover:text-white transition"
                      >
                        Inspect {issue.tableIds[0]}
                      </button>
                    )}
                    {renderIssueFixButton(issue)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Blocked Drop Banner (with optional Force Move override!) */}
      {blockedAttempt && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/60 bg-rose-950/55 px-4 py-3 text-xs text-rose-100">
          <div className="space-y-0.5">
            <div className="font-bold text-rose-200">
              Move blocked to prevent a conflict at {blockedAttempt.toTableId}:
            </div>
            <div>{blockedAttempt.reasons.join(" · ")}</div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => {
                onMoveGuests(blockedAttempt.movedIds, blockedAttempt.toTableId);
                setSelectedTableId(blockedAttempt.toTableId);
                setBlockedAttempt(null);
              }}
              className="rounded-lg border border-rose-400/50 bg-rose-500/25 px-3 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/40"
            >
              Force Move Anyway
            </button>
            <button
              onClick={() => setBlockedAttempt(null)}
              className="rounded-lg border border-slate-600 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
            >
              Keep Current Seat
            </button>
          </div>
        </div>
      )}

      {/* Unified Modern Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-1">
            <button
              onClick={() => {
                setMode("guests");
                setDragTable(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                mode === "guests"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-100"
              }`}
            >
              Move Guests
            </button>
            <button
              onClick={() => {
                setMode("tables");
                setActiveGuestId(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                mode === "tables"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-100"
              }`}
            >
              Arrange Tables
            </button>
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-slate-950 p-1">
            {(
              [
                { id: "smart", label: "Preference Aisle" },
                { id: "banquet", label: "Grand Banquet" },
                { id: "u_shape", label: "Mandap U-Shape" },
              ] as Array<{ id: LayoutPreset; label: string }>
            ).map((p) => (
              <button
                key={p.id}
                onClick={() => onAutoArrange(p.id)}
                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition ${
                  layoutPreset === p.id
                    ? "bg-emerald-500/20 text-emerald-200 border border-emerald-500/40"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search guest, family, tag, T12..."
            className="w-56 rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
          />

          <div className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-950 text-xs">
            <button
              onClick={() => setZoom((z) => Math.max(0.75, Math.round((z - 0.15) * 100) / 100))}
              className="px-2 py-1.5 text-slate-400 hover:text-white"
              title="Zoom out"
            >
              −
            </button>
            <span className="px-1.5 font-mono text-[11px] text-slate-300 w-12 text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.15) * 100) / 100))}
              className="px-2 py-1.5 text-slate-400 hover:text-white"
              title="Zoom in"
            >
              +
            </button>
            <button
              onClick={() => setZoom(1)}
              className="border-l border-slate-800 px-2.5 py-1.5 text-[11px] text-indigo-300 hover:text-white"
            >
              Fit
            </button>
          </div>
        </div>
      </div>

      {/* Filter Pills + Smart Safety Toggles */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "all", label: "All Tables" },
              { id: "elderly", label: "Elderly" },
              { id: "conflicts", label: `Conflicts (${audit.errorCount})` },
              { id: "pinned", label: `Pinned (${pinnedTableIds.size})` },
              { id: "near_food", label: "Near Food" },
              { id: "near_dj", label: "Near DJ" },
              { id: "open", label: "Open Seats" },
            ] as Array<{ id: FilterKey; label: string }>
          ).map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
                filter === f.id
                  ? "border-indigo-400/70 bg-indigo-500/20 text-indigo-200"
                  : f.id === "conflicts" && audit.errorCount > 0
                  ? "border-rose-500/50 bg-rose-950/50 text-rose-200"
                  : "border-slate-800 bg-slate-950/70 text-slate-400 hover:border-slate-600 hover:text-slate-200"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-emerald-200">
            <input
              type="checkbox"
              checked={blockConflictingDrops}
              onChange={(e) => onToggleBlockDrops(e.target.checked)}
              className="accent-emerald-500"
            />
            Block conflicting drops
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-sky-200">
            <input
              type="checkbox"
              checked={moveGroupTogether}
              onChange={(e) => onToggleMoveGroup(e.target.checked)}
              className="accent-sky-500"
            />
            Move family together
          </label>
          {mode === "tables" && (
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-amber-200">
              <input
                type="checkbox"
                checked={autoSyncTagsOnDrag}
                onChange={(e) => setAutoSyncTagsOnDrag(e.target.checked)}
                className="accent-amber-500"
              />
              Auto-sync tags
            </label>
          )}
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showGrudgeLines}
              onChange={(e) => setShowGrudgeLines(e.target.checked)}
              className="accent-rose-500"
            />
            Grudge lines
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showZoneRings}
              onChange={(e) => setShowZoneRings(e.target.checked)}
              className="accent-emerald-500"
            />
            Zone halos
          </label>
        </div>
      </div>

      {/* Contextual Active Move Status */}
      {activeGuestId && mode === "guests" && (
        <div className="flex items-center justify-between rounded-xl border border-indigo-500/50 bg-indigo-950/50 px-3.5 py-2 text-xs text-indigo-100">
          <span>
            Moving <strong>{guestMap.get(activeGuestId)?.name ?? activeGuestId}</strong>
            {moveGroupTogether ? " (+ linked family members)" : ""} — click or drop onto any table.
          </span>
          <button
            onClick={() => setActiveGuestId(null)}
            className="rounded border border-indigo-400/40 px-2 py-0.5 text-[11px] hover:bg-indigo-500/20"
          >
            Cancel (Esc)
          </button>
        </div>
      )}

      {mode === "tables" && dragTable && dragDist && dragCheck && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs ${
            dragCheck.valid
              ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-200"
              : "border-rose-500/50 bg-rose-950/40 text-rose-200"
          }`}
        >
          <span>
            Dragging <strong>{dragTable.id}</strong> → ({dragTable.x}m, {dragTable.y}m) ·{" "}
            {dragCheck.valid ? "Clean placement!" : dragCheck.reason}
          </span>
          <span className="font-mono text-[11px]">
            Food {dragDist.food}m · DJ {dragDist.dj}m · Exit {dragDist.exit}m
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-center justify-between rounded-xl border px-3.5 py-2 text-xs font-medium ${
            feedback.ok
              ? "bg-emerald-950/50 border-emerald-500/50 text-emerald-200"
              : "bg-rose-950/50 border-rose-500/50 text-rose-200"
          }`}
        >
          <span>{feedback.messages.join(" · ")}</span>
          <button onClick={() => setFeedback(null)} className="ml-3 opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* Main Studio Grid: Interactive Floor Plan + Wider Live Table Inspector (360px) */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-4 items-start">
        <div className="overflow-auto rounded-2xl border border-slate-800 floorplan-canvas-bg p-2 shadow-inner shadow-black/40">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${vw} ${vh}`}
            style={{ width: zoom === 1 ? "100%" : `${Math.round(zoom * 100)}%`, height: "auto" }}
            className={`block select-none ${mode === "tables" ? "cursor-move" : "cursor-default"}`}
            onPointerMove={handleSvgPointerMove}
            onPointerUp={handleSvgPointerUp}
            onPointerLeave={handleSvgPointerUp}
          >
            <defs>
              <linearGradient id="stageGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#b45309" stopOpacity="0.95" />
                <stop offset="100%" stopColor="#78350f" stopOpacity="0.88" />
              </linearGradient>
              <linearGradient id="aisleGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#9f1239" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#9f1239" stopOpacity="0.06" />
              </linearGradient>
              <radialGradient id="djHalo">
                <stop offset="0%" stopColor="#a855f7" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="foodHalo">
                <stop offset="0%" stopColor="#10b981" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="exitHalo">
                <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.20" />
                <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
              </radialGradient>
            </defs>

            <rect
              x={8}
              y={8}
              width={vw - 16}
              height={vh - 16}
              rx={16}
              fill="rgba(15, 23, 42, 0.35)"
              stroke="#334155"
              strokeWidth={2}
            />

            {Array.from({ length: Math.floor(hall.hall.width / 5) - 1 }).map((_, i) => {
              const gx = (i + 1) * 5 * SCALE;
              return <line key={`gx-${i}`} x1={gx} y1={8} x2={gx} y2={vh - 8} stroke="#1e293b" strokeWidth={1} />;
            })}
            {Array.from({ length: Math.floor(hall.hall.height / 5) - 1 }).map((_, i) => {
              const gy = (i + 1) * 5 * SCALE;
              return <line key={`gy-${i}`} x1={8} y1={gy} x2={vw - 8} y2={gy} stroke="#1e293b" strokeWidth={1} />;
            })}

            {showZoneRings && (
              <g pointerEvents="none">
                <circle cx={hall.zones.dj.x * SCALE} cy={hall.zones.dj.y * SCALE} r={11 * SCALE} fill="url(#djHalo)" />
                <circle cx={hall.zones.food.x * SCALE} cy={hall.zones.food.y * SCALE} r={12.5 * SCALE} fill="url(#foodHalo)" />
                <circle cx={hall.zones.exit.x * SCALE} cy={hall.zones.exit.y * SCALE} r={9 * SCALE} fill="url(#exitHalo)" />
              </g>
            )}

            {layoutPreset === "smart" && (
              <rect
                x={(hall.hall.width / 2 - 1.05) * SCALE}
                y={(hall.zones.stage.y + 1.5) * SCALE}
                width={2.1 * SCALE}
                height={(hall.hall.height - 9.5) * SCALE}
                rx={10}
                fill="url(#aisleGrad)"
                stroke="#f43f5e"
                strokeOpacity={0.2}
                strokeDasharray="6 6"
                pointerEvents="none"
              />
            )}

            {/* Zones */}
            <g pointerEvents="none">
              <rect
                x={hall.zones.stage.x * SCALE - 120}
                y={hall.zones.stage.y * SCALE - 32}
                width={240}
                height={62}
                rx={14}
                fill="url(#stageGrad)"
                stroke="#fbbf24"
                strokeWidth={1.8}
                strokeOpacity={0.7}
              />
              <text x={hall.zones.stage.x * SCALE} y={hall.zones.stage.y * SCALE - 4} textAnchor="middle" fill="#fef3c7" fontSize={12} fontWeight="800" letterSpacing={1.5}>
                MANDAP / STAGE
              </text>
              <text x={hall.zones.stage.x * SCALE} y={hall.zones.stage.y * SCALE + 13} textAnchor="middle" fill="#fde68a" fontSize={9} opacity={0.85}>
                Front Focal Center
              </text>
            </g>

            <g pointerEvents="none">
              <rect
                x={hall.zones.food.x * SCALE - 42}
                y={hall.zones.food.y * SCALE - 96}
                width={74}
                height={192}
                rx={14}
                fill="#064e3b"
                fillOpacity={0.9}
                stroke="#34d399"
                strokeWidth={1.8}
                strokeOpacity={0.75}
              />
              <text
                x={hall.zones.food.x * SCALE - 5}
                y={hall.zones.food.y * SCALE}
                textAnchor="middle"
                fill="#d1fae5"
                fontSize={11}
                fontWeight="800"
                letterSpacing={1.4}
                transform={`rotate(-90 ${hall.zones.food.x * SCALE - 5} ${hall.zones.food.y * SCALE})`}
              >
                FOOD BUFFET
              </text>
            </g>

            <g pointerEvents="none">
              <circle cx={hall.zones.dj.x * SCALE} cy={hall.zones.dj.y * SCALE} r={52} fill="#3b0764" fillOpacity={0.88} stroke="#c084fc" strokeWidth={1.8} strokeOpacity={0.75} />
              <circle cx={hall.zones.dj.x * SCALE} cy={hall.zones.dj.y * SCALE} r={64} fill="none" stroke="#a855f7" strokeWidth={1} strokeDasharray="4 5" opacity={0.5} />
              <text x={hall.zones.dj.x * SCALE} y={hall.zones.dj.y * SCALE - 3} textAnchor="middle" fill="#f3e8ff" fontSize={11} fontWeight="800" letterSpacing={1}>
                DJ BOOTH
              </text>
              <text x={hall.zones.dj.x * SCALE} y={hall.zones.dj.y * SCALE + 12} textAnchor="middle" fill="#d8b4fe" fontSize={8.5}>
                Loud Zone
              </text>
            </g>

            <g pointerEvents="none">
              <rect
                x={hall.zones.exit.x * SCALE - 52}
                y={hall.zones.exit.y * SCALE - 28}
                width={94}
                height={52}
                rx={12}
                fill="#172554"
                fillOpacity={0.92}
                stroke="#60a5fa"
                strokeWidth={1.8}
                strokeOpacity={0.75}
              />
              <text x={hall.zones.exit.x * SCALE - 5} y={hall.zones.exit.y * SCALE - 4} textAnchor="middle" fill="#dbeafe" fontSize={10.5} fontWeight="800" letterSpacing={0.8}>
                EXIT
              </text>
              <text x={hall.zones.exit.x * SCALE - 5} y={hall.zones.exit.y * SCALE + 11} textAnchor="middle" fill="#93c5fd" fontSize={8}>
                &amp; Washroom
              </text>
            </g>

            {dragTable && (
              <g pointerEvents="none" opacity={0.55}>
                <line x1={dragTable.x * SCALE} y1={8} x2={dragTable.x * SCALE} y2={vh - 8} stroke="#818cf8" strokeDasharray="4 4" strokeWidth={1.2} />
                <line x1={8} y1={dragTable.y * SCALE} x2={vw - 8} y2={dragTable.y * SCALE} stroke="#818cf8" strokeDasharray="4 4" strokeWidth={1.2} />
              </g>
            )}

            {grudgeLines.map((gl) => {
              const bad =
                (gl.type === "HARD_GRUDGE" && gl.taId === gl.tbId) ||
                (gl.type === "EXTREME_GRUDGE" && gl.distM <= 8.0);
              return (
                <line
                  key={gl.key}
                  x1={gl.ax * SCALE}
                  y1={gl.ay * SCALE}
                  x2={gl.bx * SCALE}
                  y2={gl.by * SCALE}
                  stroke={bad ? "#fb7185" : "#10b981"}
                  strokeWidth={bad ? 2.5 : 1.1}
                  strokeDasharray={bad ? "none" : "4 5"}
                  opacity={bad ? 0.95 : 0.35}
                  pointerEvents="none"
                />
              );
            })}

            {hall.tables.map((t) => {
              const isDraggingThis = dragTable?.id === t.id;
              const cx = (isDraggingThis ? dragTable.x : t.x) * SCALE;
              const cy = (isDraggingThis ? dragTable.y : t.y) * SCALE;
              const occ = assignment[t.id] ?? [];
              const meta = tableMeta[t.id];
              const isPinned = pinnedTableIds.has(t.id);
              const isHovered = hoveredTableId === t.id;
              const isSelected = selectedTableId === t.id;
              const isRecent = recentlyAddedTableId === t.id;
              const hasConflict = isDraggingThis ? !(dragCheck?.valid ?? true) : isTableErrored(t.id);
              const visible = matchesFilter(t);

              const liveDropOk =
                mode === "guests" && activeGuestId && isHovered
                  ? evaluateGuestMove(activeGuestId, t.id, assignment, hall, guests, relationships, {
                      moveGroup: moveGroupTogether,
                      pinnedTableIds,
                    }).ok
                  : null;

              const ringColor =
                liveDropOk === true
                  ? "#10b981"
                  : liveDropOk === false
                  ? "#f43f5e"
                  : hasConflict
                  ? "#f43f5e"
                  : isPinned
                  ? "#f59e0b"
                  : isSelected
                  ? "#818cf8"
                  : meta?.color ?? "#475569";

              const chairDots = Math.min(t.capacity, 14);
              return (
                <g
                  key={t.id}
                  opacity={visible ? 1 : 0.18}
                  className="transition-opacity duration-150"
                  onClick={() => handleTableClick(t)}
                  onPointerDown={(e) => handleTablePointerDown(e, t)}
                  onMouseEnter={() => setHoveredTableId(t.id)}
                  onMouseLeave={() => setHoveredTableId(null)}
                  onDragOver={(e) => {
                    if (mode !== "guests") return;
                    e.preventDefault();
                    setHoveredTableId(t.id);
                  }}
                  onDragLeave={() => setHoveredTableId(null)}
                  onDrop={() => {
                    if (mode !== "guests" || !activeGuestId) return;
                    handlePlaceGuestAtTable(activeGuestId, t.id);
                  }}
                  style={{ cursor: mode === "tables" ? "grab" : activeGuestId ? "copy" : "pointer" }}
                >
                  {hasConflict && (
                    <circle cx={cx} cy={cy} r={rPx + 4} fill="none" stroke="#f43f5e" strokeWidth={2.5} className="conflict-pulse" pointerEvents="none" />
                  )}
                  {isRecent && !hasConflict && (
                    <circle cx={cx} cy={cy} r={rPx + 9} fill="none" stroke="#38bdf8" strokeWidth={2.2} strokeDasharray="5 3" className="new-table-ring" pointerEvents="none" />
                  )}
                  {isSelected && (
                    <circle cx={cx} cy={cy} r={rPx + 10} fill="rgba(129, 140, 248, 0.12)" stroke="#818cf8" strokeWidth={1.2} strokeDasharray="3 3" pointerEvents="none" />
                  )}

                  {Array.from({ length: chairDots }).map((_, ci) => {
                    const ang = (ci / chairDots) * Math.PI * 2 - Math.PI / 2;
                    const px = cx + (rPx + 5.2) * Math.cos(ang);
                    const py = cy + (rPx + 5.2) * Math.sin(ang);
                    const gId = occ[ci];
                    const g = gId ? guestMap.get(gId) : undefined;
                    const dotFill = !g ? "#0f172a" : g.ageGroup === "elderly" ? "#34d399" : g.ageGroup === "kid" ? "#38bdf8" : "#818cf8";
                    return <circle key={ci} cx={px} cy={py} r={3.3} fill={dotFill} stroke={g ? dotFill : "#475569"} strokeWidth={1} />;
                  })}

                  <circle cx={cx} cy={cy} r={rPx} fill={isHovered ? "#17233f" : "#0b1224"} stroke={ringColor} strokeWidth={isSelected || isHovered || hasConflict || isPinned ? 3 : 2} />
                  <circle cx={cx} cy={cy} r={rPx - 4.5} fill="none" stroke={meta?.color ?? "#334155"} strokeOpacity={0.35} strokeWidth={1.2} />
                  <text x={cx} y={cy - 2} textAnchor="middle" fill="#f8fafc" fontSize={11} fontWeight="700">
                    {t.id}
                  </text>
                  <text x={cx} y={cy + 11} textAnchor="middle" fill={occ.length > t.capacity ? "#fda4af" : "#94a3b8"} fontSize={9} fontWeight="600">
                    {occ.length}/{t.capacity}
                  </text>

                  {meta?.hasElderly && (
                    <g pointerEvents="none">
                      <circle cx={cx + rPx - 2} cy={cy - rPx + 2} r={7.5} fill="#065f46" stroke="#34d399" strokeWidth={1.2} />
                      <text x={cx + rPx - 2} y={cy - rPx + 5} textAnchor="middle" fill="#d1fae5" fontSize={8} fontWeight="800">E</text>
                    </g>
                  )}

                  {isPinned && (
                    <g pointerEvents="none">
                      <circle cx={cx - rPx + 2} cy={cy - rPx + 2} r={7.5} fill="#78350f" stroke="#fbbf24" strokeWidth={1.2} />
                      <rect x={cx - rPx - 1} y={cy - rPx + 1.5} width={6} height={4.5} rx={1} fill="#fef3c7" />
                      <path d={`M ${cx - rPx + 0.3} ${cy - rPx + 1.5} v -1.5 a 1.7 1.7 0 0 1 3.4 0 v 1.5`} fill="none" stroke="#fef3c7" strokeWidth={1.2} />
                    </g>
                  )}
                </g>
              );
            })}

            {hoveredTable && !dragTable && (() => {
              const tipX = Math.min(vw - 200, Math.max(14, hoveredTable.x * SCALE + 32));
              const tipY = Math.max(14, hoveredTable.y * SCALE - 70);
              const hMeta = tableMeta[hoveredTable.id];
              const hDist = getDistances(hoveredTable.x, hoveredTable.y, hall);
              const hIssues = audit.tableIssues[hoveredTable.id] ?? [];
              return (
                <g pointerEvents="none">
                  <rect
                    x={tipX}
                    y={tipY}
                    width={186}
                    height={56}
                    rx={8}
                    fill="#020617"
                    fillOpacity={0.95}
                    stroke={hoverLiveCheck ? (hoverLiveCheck.ok ? "#10b981" : "#f43f5e") : hIssues.some((i) => i.severity === "error") ? "#f43f5e" : "#475569"}
                    strokeWidth={1.2}
                  />
                  <text x={tipX + 10} y={tipY + 17} fill="#f8fafc" fontSize={10.5} fontWeight="700">
                    {hoveredTable.id} · {hMeta?.family ?? "Empty"}
                  </text>
                  <text x={tipX + 10} y={tipY + 32} fill="#94a3b8" fontSize={8.8}>
                    Food {hDist.food}m · DJ {hDist.dj}m · Exit {hDist.exit}m
                  </text>
                  <text
                    x={tipX + 10}
                    y={tipY + 47}
                    fill={
                      hoverLiveCheck
                        ? hoverLiveCheck.ok ? "#34d399" : "#fb7185"
                        : hIssues.some((i) => i.severity === "error") ? "#fb7185" : "#cbd5e1"
                    }
                    fontSize={8.6}
                    fontWeight="600"
                  >
                    {hoverLiveCheck
                      ? hoverLiveCheck.ok ? "Drop OK — no hard clash" : "Blocked — would cause conflict!"
                      : hIssues.some((i) => i.severity === "error")
                      ? `${hIssues.filter((i) => i.severity === "error").length} conflict(s) — click to fix`
                      : hoveredTable.tags.length ? hoveredTable.tags.join(", ") : "General center table"}
                  </text>
                </g>
              );
            })()}
          </svg>
        </div>

        {/* Wider Live Side Table Inspector (360px) */}
        {selectedTable && selectedDist && (
          <aside className="rounded-2xl border border-slate-800 bg-slate-950/85 p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="h-3.5 w-3.5 rounded-full" style={{ background: tableMeta[selectedTable.id]?.color }} />
                  <h3 className="text-lg font-bold text-white">{selectedTable.id}</h3>
                  {pinnedTableIds.has(selectedTable.id) && (
                    <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      Locked
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  {tableMeta[selectedTable.id]?.family} · ({selectedTable.x}m, {selectedTable.y}m)
                </p>
              </div>
              <button
                onClick={() => onTogglePin(selectedTable.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold border transition ${
                  pinnedTableIds.has(selectedTable.id)
                    ? "border-amber-500/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
                    : "border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-500/50 hover:text-amber-200"
                }`}
              >
                {pinnedTableIds.has(selectedTable.id) ? "Unlock" : "Pin"}
              </button>
            </div>

            {/* Live Per-Table Conflicts with Fix Buttons */}
            {selectedIssues.length > 0 && (
              <div className="rounded-xl border border-rose-500/45 bg-rose-950/35 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-rose-200">
                    {selectedIssues.length} Issue(s) on {selectedTable.id}
                  </span>
                  {selectedIssues.some((i) => i.fixAction === "auto_fix_seating") && (
                    <button
                      onClick={() => onAutoFixTable(selectedTable.id)}
                      className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      Auto-Fix Table
                    </button>
                  )}
                </div>
                <ul className="space-y-1.5 text-[11px] text-rose-100">
                  {selectedIssues.map((issue) => (
                    <li key={issue.id} className="flex items-start justify-between gap-2">
                      <span>• {issue.message}</span>
                      {issue.fixAction === "snap_table" && (
                        <button onClick={() => onSnapTable(selectedTable.id)} className="shrink-0 underline text-rose-200">
                          Snap
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">Capacity</span>
                <span className={`font-mono font-semibold ${selectedOcc.length > selectedTable.capacity ? "text-rose-300" : "text-slate-200"}`}>
                  {selectedOcc.length} / {selectedTable.capacity} seats
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    selectedOcc.length > selectedTable.capacity
                      ? "bg-rose-500"
                      : selectedOcc.length === selectedTable.capacity
                      ? "bg-emerald-500"
                      : "bg-indigo-500"
                  }`}
                  style={{ width: `${Math.min(100, (selectedOcc.length / Math.max(1, selectedTable.capacity)) * 100)}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                { label: "Food Buffet", val: `${selectedDist.food}m`, accent: "text-emerald-300" },
                { label: "DJ Booth", val: `${selectedDist.dj}m`, accent: "text-purple-300" },
                { label: "Mandap / Stage", val: `${selectedDist.stage}m`, accent: "text-amber-300" },
                { label: "Exit / Washroom", val: `${selectedDist.exit}m`, accent: "text-sky-300" },
              ].map((d) => (
                <div key={d.label} className="rounded-lg border border-slate-800/80 bg-slate-900/70 px-3 py-2">
                  <div className="text-[10.5px] text-slate-500">{d.label}</div>
                  <div className={`font-mono font-semibold ${d.accent}`}>{d.val}</div>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-300">Table Preferences</span>
                <button
                  onClick={() =>
                    onUpdateTableTags(selectedTable.id, deriveTagsFromPosition(selectedTable.x, selectedTable.y, hall))
                  }
                  className="text-[11px] text-indigo-400 hover:underline"
                >
                  Sync from spot
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_TAGS.map((tag) => {
                  const active = selectedTable.tags.includes(tag);
                  return (
                    <button
                      key={tag}
                      onClick={() => {
                        const next = active
                          ? selectedTable.tags.filter((x) => x !== tag)
                          : [...selectedTable.tags, tag];
                        onUpdateTableTags(selectedTable.id, next);
                      }}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition ${
                        active
                          ? "border-indigo-400/70 bg-indigo-500/20 text-indigo-200"
                          : "border-slate-800 bg-slate-900 text-slate-500 hover:text-slate-300"
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
              {selectedSuggestion && (
                <button
                  onClick={() => onSnapTable(selectedTable.id)}
                  className="w-full rounded-lg border border-indigo-500/40 bg-indigo-500/10 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/20 transition"
                >
                  Snap Table to Best Spot ({selectedSuggestion.x}m, {selectedSuggestion.y}m)
                </button>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-300">
                  Seated Guests ({selectedOcc.length})
                </span>
                <span className="text-[11px] text-slate-500">Click or drag</span>
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-60 overflow-y-auto pr-1">
                {selectedOcc.map((gid) => {
                  const g = guestMap.get(gid);
                  const isPicked = activeGuestId === gid;
                  return (
                    <button
                      key={gid}
                      type="button"
                      draggable
                      onDragStart={() => {
                        setMode("guests");
                        setActiveGuestId(gid);
                      }}
                      onClick={() => {
                        setMode("guests");
                        setActiveGuestId((prev) => (prev === gid ? null : gid));
                      }}
                      title={`${g?.familyGroup ?? ""} · ${g?.ageGroup ?? ""}${g?.age ? ` (${g.age}y)` : ""} · ${g?.side ?? ""}`}
                      className={`cursor-grab rounded-lg px-2.5 py-1.5 text-xs font-medium border transition ${
                        isPicked
                          ? "border-indigo-400 bg-indigo-600 text-white ring-2 ring-indigo-400/50"
                          : g?.ageGroup === "elderly"
                          ? "border-emerald-700/60 bg-emerald-950/90 text-emerald-200 hover:border-emerald-400"
                          : g?.ageGroup === "kid"
                          ? "border-sky-700/60 bg-sky-950/90 text-sky-200 hover:border-sky-400"
                          : "border-slate-700 bg-slate-900 text-slate-100 hover:border-indigo-400"
                      }`}
                    >
                      {g?.name ?? gid}
                    </button>
                  );
                })}
                {selectedOcc.length === 0 && (
                  <p className="text-xs italic text-slate-500">No guests seated at this table yet.</p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-slate-800/80 pt-3 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" /> Elderly
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-sky-400" /> Kid
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-indigo-400" /> Adult
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full border border-slate-500" /> Empty
              </span>
            </div>
          </aside>
        )}
      </div>

      {/* LARGE EXPANDED TABLE CARDS GRID (2-3 roomy cards per row!) */}
      <div className="space-y-3 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            onClick={() => setShowCardsGrid((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/80 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-slate-600 hover:text-white transition"
          >
            <span>{showCardsGrid ? "▾" : "▸"}</span>
            <span>
              Table Cards ({filteredCards.length}/{hall.tables.length})
            </span>
          </button>
          <span className="text-xs text-slate-400">
            Drag any guest chip onto another table card to move them (conflicts checked live).
          </span>
        </div>

        {showCardsGrid && (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 max-h-[820px] overflow-y-auto pr-1 pb-2">
            {filteredCards.map((t) => {
              const guestIds = assignment[t.id] ?? [];
              const isPinned = pinnedTableIds.has(t.id);
              const isSelected = selectedTableId === t.id;
              const tIssues = audit.tableIssues[t.id] ?? [];
              const hasErr = tIssues.some((i) => i.severity === "error");
              const tDist = getDistances(t.x, t.y, hall);
              const fillPct = Math.min(100, (guestIds.length / Math.max(1, t.capacity)) * 100);

              return (
                <div
                  key={t.id}
                  onClick={() => handleTableClick(t)}
                  onDragOver={(e) => {
                    if (mode !== "guests") return;
                    e.preventDefault();
                    setHoveredTableId(t.id);
                  }}
                  onDrop={() => {
                    if (mode !== "guests" || !activeGuestId) return;
                    handlePlaceGuestAtTable(activeGuestId, t.id);
                  }}
                  className={`rounded-2xl border p-5 min-h-[205px] flex flex-col gap-3 transition cursor-pointer shadow-md shadow-black/25 ${
                    hasErr
                      ? "border-rose-500/70 bg-rose-950/20 hover:border-rose-400"
                      : isSelected
                      ? "border-indigo-500 bg-slate-900"
                      : "border-slate-800 bg-slate-950/75 hover:border-slate-600"
                  }`}
                >
                  {/* Large Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-block h-3.5 w-3.5 rounded-full"
                          style={{ background: tableMeta[t.id]?.color }}
                        />
                        <span className="text-base font-bold text-white">{t.id}</span>
                        <span className={`font-mono text-xs font-semibold ${guestIds.length > t.capacity ? "text-rose-300" : "text-slate-300"}`}>
                          {guestIds.length}/{t.capacity} seats
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">
                        {tableMeta[t.id]?.family} · F:{tDist.food}m · DJ:{tDist.dj}m · E:{tDist.exit}m
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {hasErr && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onAutoFixTable(t.id);
                          }}
                          className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                        >
                          Fix
                        </button>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onTogglePin(t.id);
                        }}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold border transition ${
                          isPinned
                            ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                            : "border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-500/40 hover:text-amber-200"
                        }`}
                      >
                        {isPinned ? "Locked" : "Pin"}
                      </button>
                    </div>
                  </div>

                  {/* Live Occupancy Bar */}
                  <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        guestIds.length > t.capacity
                          ? "bg-rose-500"
                          : guestIds.length === t.capacity
                          ? "bg-emerald-500"
                          : "bg-indigo-500"
                      }`}
                      style={{ width: `${fillPct}%` }}
                    />
                  </div>

                  {/* Zone Tags */}
                  {t.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {t.tags.map((tg) => (
                        <span
                          key={tg}
                          className="rounded-full border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-[10.5px] text-slate-300"
                        >
                          {tg}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Inline Conflict Alert right inside the card! */}
                  {tIssues.length > 0 && (
                    <div
                      className={`rounded-xl px-3 py-2 text-[11px] space-y-1 border ${
                        hasErr
                          ? "border-rose-500/40 bg-rose-950/45 text-rose-200"
                          : "border-amber-500/35 bg-amber-950/35 text-amber-200"
                      }`}
                    >
                      {tIssues.slice(0, 2).map((iss) => (
                        <div key={iss.id}>• {iss.message}</div>
                      ))}
                      {tIssues.length > 2 && (
                        <div className="opacity-80">+ {tIssues.length - 2} more issue(s) — click to inspect</div>
                      )}
                    </div>
                  )}

                  {/* Larger Readable Guest Chips */}
                  <div className="flex flex-wrap gap-2 mt-auto pt-1">
                    {guestIds.map((gId) => {
                      const g = guestMap.get(gId);
                      const isPicked = activeGuestId === gId;
                      return (
                        <button
                          key={gId}
                          type="button"
                          draggable
                          onDragStart={(e) => {
                            e.stopPropagation();
                            setMode("guests");
                            setActiveGuestId(gId);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMode("guests");
                            setActiveGuestId((prev) => (prev === gId ? null : gId));
                          }}
                          title={`${g?.familyGroup ?? ""} · ${g?.ageGroup ?? ""}${g?.age ? ` (${g.age}y)` : ""} · ${g?.side ?? ""}`}
                          className={`cursor-grab rounded-lg px-2.5 py-1.5 text-xs font-medium border transition ${
                            isPicked
                              ? "border-indigo-400 bg-indigo-600 text-white"
                              : g?.ageGroup === "elderly"
                              ? "bg-emerald-950 text-emerald-200 border-emerald-700/70 hover:border-emerald-400"
                              : g?.ageGroup === "kid"
                              ? "bg-sky-950 text-sky-200 border-sky-700/70 hover:border-sky-400"
                              : "bg-slate-800/90 text-slate-100 border-slate-700/70 hover:border-indigo-400"
                          }`}
                        >
                          {g?.name ?? gId}
                        </button>
                      );
                    })}
                    {guestIds.length === 0 && (
                      <span className="text-xs text-slate-500 italic">Empty table — drop guests here</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};