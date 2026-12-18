import React, { useMemo, useState } from "react";
import type { Guest, HallLayout, Relationship } from "../../amplify/functions/shared/types";
import { auditAllTables, evaluateGuestMove, type DragFeedback } from "../lib/conflictChecker";

interface HallMapProps {
  hall: HallLayout;
  guests: Guest[];
  relationships: Relationship[];
  assignment: Record<string, string[]>;
  pinnedTableIds: Set<string>;
  onTogglePin: (tableId: string) => void;
  onMoveGuest: (guestId: string, toTableId: string) => void;
}

const SCALE = 22; // 1 meter = 22 px

const FAMILY_PALETTE = [
  "#0ea5e9", "#22c55e", "#a855f7", "#f97316",
  "#eab308", "#ec4899", "#14b8a6", "#6366f1",
  "#f43f5e", "#84cc16",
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
  onTogglePin,
  onMoveGuest,
}) => {
  const [draggingGuestId, setDraggingGuestId] = useState<string | null>(null);
  const [hoveredTableId, setHoveredTableId] = useState<string | null>(null);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(hall.tables[0]?.id ?? null);
  const [search, setSearch] = useState("");
  const [showGrudgeLines, setShowGrudgeLines] = useState(true);
  const [feedback, setFeedback] = useState<DragFeedback | null>(null);

  const guestMap = useMemo(() => new Map(guests.map((g) => [g.id, g])), [guests]);
  const tableMap = useMemo(() => new Map(hall.tables.map((t) => [t.id, t])), [hall.tables]);
  const tableAudit = useMemo(
    () => auditAllTables(assignment, hall, relationships),
    [assignment, hall, relationships]
  );

  // Reverse lookup for grudge line-of-sight overlay
  const guestToTable = useMemo(() => {
    const m = new Map<string, string>();
    for (const [tId, ids] of Object.entries(assignment)) {
      for (const id of ids) m.set(id, tId);
    }
    return m;
  }, [assignment]);

  // Dominant family color per table for visual cluster clarity
  const tableColors = useMemo(() => {
    const out: Record<string, string> = {};
    for (const t of hall.tables) {
      const occ = assignment[t.id] ?? [];
      if (occ.length === 0) {
        out[t.id] = "#0f172a";
        continue;
      }
      const counts = new Map<string, number>();
      for (const gid of occ) {
        const fam = guestMap.get(gid)?.familyGroup ?? "General";
        counts.set(fam, (counts.get(fam) ?? 0) + 1);
      }
      const topFam = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      out[t.id] = colorForFamily(topFam);
    }
    return out;
  }, [assignment, guestMap, hall.tables]);

  const grudgeLines = useMemo(() => {
    if (!showGrudgeLines) return [];
    return relationships
      .filter((r) => r.type === "EXTREME_GRUDGE" || r.type === "HARD_GRUDGE")
      .slice(0, 20)
      .map((r, i) => {
        const ta = tableMap.get(guestToTable.get(r.a) ?? "");
        const tb = tableMap.get(guestToTable.get(r.b) ?? "");
        if (!ta || !tb) return null;
        const distM = Math.hypot(ta.x - tb.x, ta.y - tb.y);
        return { key: `${r.a}-${r.b}-${i}`, ta, tb, distM, type: r.type };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [showGrudgeLines, relationships, guestToTable, tableMap]);

  const handleDropOnTable = (tableId: string) => {
    if (!draggingGuestId) return;
    const check = evaluateGuestMove(
      draggingGuestId,
      tableId,
      assignment,
      hall,
      guests,
      relationships
    );
    setFeedback(check);
    onMoveGuest(draggingGuestId, tableId);
    setSelectedTableId(tableId);
    setDraggingGuestId(null);
    setHoveredTableId(null);
  };

  const filteredTables = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return hall.tables;
    return hall.tables.filter((t) => {
      if (t.id.toLowerCase().includes(q)) return true;
      const occ = assignment[t.id] ?? [];
      return occ.some((id) => {
        const g = guestMap.get(id);
        return g?.name.toLowerCase().includes(q) || g?.familyGroup.toLowerCase().includes(q);
      });
    });
  }, [search, hall.tables, assignment, guestMap]);

  return (
    <div className="space-y-4">
      {/* Toolbar & Live What-If Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-xs text-slate-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={showGrudgeLines}
              onChange={(e) => setShowGrudgeLines(e.target.checked)}
              className="accent-rose-500"
            />
            Show Grudge Separation Lines
          </label>
          <span className="text-slate-500">|</span>
          <span>Click a table to inspect • Drag guest chips onto any table • Lock favorite tables</span>
        </div>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search guest, family, or T12..."
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none w-60"
        />
      </div>

      {feedback && (
        <div
          className={`rounded-lg px-4 py-2 text-sm font-medium border ${
            feedback.ok
              ? "bg-emerald-950/60 border-emerald-500 text-emerald-200"
              : "bg-rose-950/60 border-rose-500 text-rose-200"
          }`}
        >
          {feedback.messages.join(" | ")}
        </div>
      )}

      {/* 2D Scaled SVG Hall Map */}
      <div className="overflow-auto rounded-xl border border-slate-700 bg-slate-950 p-2">
        <svg width={hall.hall.width * SCALE} height={hall.hall.height * SCALE} className="block">
          {/* Hall Zones */}
          {[
            { label: "FOOD BUFFET", pt: hall.zones.food, fill: "#14532d" },
            { label: "MANDAP / STAGE", pt: hall.zones.stage, fill: "#713f12" },
            { label: "DJ / SPEAKERS", pt: hall.zones.dj, fill: "#581c87" },
            { label: "EXIT / WASHROOM", pt: hall.zones.exit, fill: "#1e3a8a" },
          ].map((z) => (
            <g key={z.label}>
              <circle cx={z.pt.x * SCALE} cy={z.pt.y * SCALE} r={38} fill={z.fill} opacity={0.75} />
              <text
                x={z.pt.x * SCALE}
                y={z.pt.y * SCALE + 4}
                textAnchor="middle"
                fill="#f8fafc"
                fontSize={9}
                fontWeight="bold"
              >
                {z.label}
              </text>
            </g>
          ))}

          {/* Grudge Separation Lines (Peace Proof overlay) */}
          {grudgeLines.map((gl) => {
            const bad =
              (gl.type === "HARD_GRUDGE" && gl.ta.id === gl.tb.id) ||
              (gl.type === "EXTREME_GRUDGE" && gl.distM <= 8.0);
            return (
              <line
                key={gl.key}
                x1={gl.ta.x * SCALE}
                y1={gl.ta.y * SCALE}
                x2={gl.tb.x * SCALE}
                y2={gl.tb.y * SCALE}
                stroke={bad ? "#f43f5e" : "#10b981"}
                strokeWidth={bad ? 2.5 : 1}
                strokeDasharray={bad ? "none" : "4 4"}
                opacity={bad ? 0.9 : 0.35}
              />
            );
          })}

          {/* All Tables */}
          {hall.tables.map((t) => {
            const occ = assignment[t.id] ?? [];
            const isPinned = pinnedTableIds.has(t.id);
            const isHovered = hoveredTableId === t.id;
            const isSelected = selectedTableId === t.id;
            const st = tableAudit[t.id];
            const hasBad = st?.hasHardConflict || st?.hasExtremeConflict || st?.overCapacity;
            const hasElders = occ.some((id) => guestMap.get(id)?.ageGroup === "elderly");

            const liveCheck =
              draggingGuestId && isHovered
                ? evaluateGuestMove(draggingGuestId, t.id, assignment, hall, guests, relationships)
                : null;

            const stroke = liveCheck
              ? liveCheck.ok
                ? "#10b981"
                : "#f43f5e"
              : hasBad
              ? "#f43f5e"
              : isPinned
              ? "#f59e0b"
              : isSelected
              ? "#818cf8"
              : "#475569";

            return (
              <g
                key={t.id}
                onClick={() => setSelectedTableId(t.id)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setHoveredTableId(t.id);
                }}
                onDragLeave={() => setHoveredTableId(null)}
                onDrop={() => handleDropOnTable(t.id)}
                style={{ cursor: "pointer" }}
              >
                <rect
                  x={t.x * SCALE - 35}
                  y={t.y * SCALE - 22}
                  width={70}
                  height={44}
                  rx={10}
                  fill="#0f172a"
                  stroke={stroke}
                  strokeWidth={isHovered || isPinned || isSelected || hasBad ? 3 : 1.5}
                />
                {/* Family cluster color strip */}
                <rect
                  x={t.x * SCALE - 35}
                  y={t.y * SCALE - 22}
                  width={70}
                  height={6}
                  rx={3}
                  fill={tableColors[t.id]}
                  opacity={0.85}
                />
                <text
                  x={t.x * SCALE}
                  y={t.y * SCALE - 2}
                  textAnchor="middle"
                  fill="#f1f5f9"
                  fontSize={10.5}
                  fontWeight="bold"
                >
                  {t.id} ({occ.length}/{t.capacity}){hasElders ? " E" : ""}
                </text>
                <text
                  x={t.x * SCALE}
                  y={t.y * SCALE + 13}
                  textAnchor="middle"
                  fill={isPinned ? "#fbbf24" : "#94a3b8"}
                  fontSize={8.5}
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePin(t.id);
                  }}
                >
                  {isPinned ? "LOCKED" : hasBad ? "CONFLICT!" : "Pin Table"}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Selected Table Focus + Full Searchable 50-Table Guest Chip Drawer */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2 max-h-80 overflow-y-auto pr-1">
        {filteredTables.map((t) => {
          const guestIds = assignment[t.id] ?? [];
          const isPinned = pinnedTableIds.has(t.id);
          const isSelected = selectedTableId === t.id;
          return (
            <div
              key={t.id}
              onDragOver={(e) => {
                e.preventDefault();
                setHoveredTableId(t.id);
              }}
              onDrop={() => handleDropOnTable(t.id)}
              className={`rounded-lg border p-2.5 transition ${
                isSelected
                  ? "border-indigo-500 bg-slate-900"
                  : "border-slate-800 bg-slate-900/70"
              }`}
            >
              <div className="flex items-center justify-between text-xs font-semibold mb-1.5">
                <span className="flex items-center gap-1.5">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-full"
                    style={{ background: tableColors[t.id] }}
                  />
                  {t.id} ({guestIds.length}/{t.capacity})
                </span>
                <button
                  onClick={() => onTogglePin(t.id)}
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    isPinned
                      ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                      : "text-slate-400 hover:text-amber-300"
                  }`}
                >
                  {isPinned ? "Locked" : "Pin"}
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {guestIds.map((gId) => {
                  const g = guestMap.get(gId);
                  return (
                    <span
                      key={gId}
                      draggable
                      onDragStart={() => setDraggingGuestId(gId)}
                      title={`${g?.familyGroup ?? ""} • ${g?.ageGroup ?? ""} • ${g?.side ?? ""}`}
                      className={`cursor-grab rounded px-1.5 py-0.5 text-[11px] hover:bg-indigo-600 transition ${
                        g?.ageGroup === "elderly"
                          ? "bg-emerald-950 text-emerald-200 border border-emerald-700/60"
                          : g?.ageGroup === "kid"
                          ? "bg-sky-950 text-sky-200 border border-sky-700/60"
                          : "bg-slate-800 text-slate-100"
                      }`}
                    >
                      {g?.name ?? gId}
                    </span>
                  );
                })}
                {guestIds.length === 0 && (
                  <span className="text-[11px] text-slate-500 italic">Empty table</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};