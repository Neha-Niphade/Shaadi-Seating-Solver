import React, { useMemo, useRef, useState } from "react";
import { uploadData } from "aws-amplify/storage";
import type {
  Guest,
  HallLayout,
  RankedPlan,
  Relationship,
  SolveResponse,
  TableDef,
} from "../amplify/functions/shared/types";
import sampleWedding from "../sample-data/wedding_400_guests.json";
import { HallMap } from "./components/HallMap";
import { ManualDataPanel } from "./components/ManualDataPanel";
import { runSolve, saveWedding } from "./lib/api";
import {
  auditHallDetailed,
  autoResolveConflicts,
  buildSmartInitialMap,
} from "./lib/conflictChecker";
import { exportPlanToCsv, parseGuestsCsv } from "./lib/csvParser";
import {
  autoArrangeTablesByPreferences,
  deriveTagsFromPosition,
  findSmartTablePosition,
  type LayoutPreset,
} from "./lib/tableLayout";

interface AppProps {
  cloudConnected: boolean;
  userEmail?: string;
  onSignOut?: () => void;
}

interface UndoSnapshot {
  hall: HallLayout;
  guests: Guest[];
  relationships: Relationship[];
  assignment: Record<string, string[]>;
  label: string;
}

export default function App({ cloudConnected, userEmail, onSignOut }: AppProps) {
  const [weddingId, setWeddingId] = useState<string>(sampleWedding.weddingId);
  const [layoutPreset, setLayoutPreset] = useState<LayoutPreset>("smart");

  // Arrange hall cleanly AND generate a conflict-free smart initial seating map
  const initialData = useMemo(() => {
    const cleanHall = autoArrangeTablesByPreferences(sampleWedding.hall as HallLayout, "smart");
    const demoGuests = sampleWedding.guests as Guest[];
    const demoRels = sampleWedding.relationships as Relationship[];
    const cleanMap = buildSmartInitialMap(cleanHall, demoGuests, demoRels);
    return { cleanHall, demoGuests, demoRels, cleanMap };
  }, []);

  const [hall, setHall] = useState<HallLayout>(initialData.cleanHall);
  const [guests, setGuests] = useState<Guest[]>(initialData.demoGuests);
  const [relationships, setRelationships] = useState<Relationship[]>(initialData.demoRels);
  const [assignment, setAssignment] = useState<Record<string, string[]>>(initialData.cleanMap);

  const [pinnedTableIds, setPinnedTableIds] = useState<Set<string>>(new Set());
  const [recentlyAddedTableId, setRecentlyAddedTableId] = useState<string | null>(null);
  const [blockConflictingDrops, setBlockConflictingDrops] = useState<boolean>(true);
  const [moveGroupTogether, setMoveGroupTogether] = useState<boolean>(true);
  const [focusTabSignal, setFocusTabSignal] = useState<{
    tab: "guests" | "rules" | "tables";
    nonce: number;
  } | null>(null);

  const [undoSnap, setUndoSnap] = useState<UndoSnapshot | null>(null);
  const [solveResp, setSolveResp] = useState<SolveResponse | null>(null);
  const [activePlanIdx, setActivePlanIdx] = useState<number>(0);
  const [solving, setSolving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");

  const fileRef = useRef<HTMLInputElement>(null);
  const activePlan: RankedPlan | null = solveResp?.topPlans[activePlanIdx] ?? null;

  const saveUndo = (label: string) => {
    setUndoSnap({ hall, guests, relationships, assignment, label });
  };

  const handleUndo = () => {
    if (!undoSnap) return;
    setHall(undoSnap.hall);
    setGuests(undoSnap.guests);
    setRelationships(undoSnap.relationships);
    setAssignment(undoSnap.assignment);
    setStatusMsg(`Undid: ${undoSnap.label}.`);
    setErrorMsg("");
    setUndoSnap(null);
  };

  // Real-time audit powering KPI strip
  const liveAudit = useMemo(
    () => auditHallDetailed(assignment, hall, guests, relationships),
    [assignment, hall, guests, relationships]
  );

  const liveKpis = useMemo(() => {
    const totalSeats = hall.tables.reduce((s, t) => s + t.capacity, 0);
    const seatedCount = Object.values(assignment).reduce((s, arr) => s + arr.length, 0);
    const guestById = new Map(guests.map((g) => [g.id, g]));
    const tableById = new Map(hall.tables.map((t) => [t.id, t]));
    let elderSum = 0;
    let elderCount = 0;
    for (const [tId, ids] of Object.entries(assignment)) {
      const t = tableById.get(tId);
      if (!t) continue;
      for (const gid of ids) {
        if (guestById.get(gid)?.ageGroup === "elderly") {
          elderSum += Math.hypot(t.x - hall.zones.food.x, t.y - hall.zones.food.y);
          elderCount++;
        }
      }
    }
    return {
      totalSeats,
      freeSeats: totalSeats - seatedCount,
      elderAvgFood: elderCount > 0 ? elderSum / elderCount : null,
    };
  }, [hall, guests, assignment]);

  // --- Guest Handlers ---
  const handleAddGuest = (guest: Guest) => {
    saveUndo(`add ${guest.name}`);
    const nextGuests = [
      ...guests.map((g) =>
        guest.coupleWith && g.id === guest.coupleWith ? { ...g, coupleWith: guest.id } : g
      ),
      guest,
    ];
    setGuests(nextGuests);

    // Seat beside partner/parent if linked & room exists; else first open spot
    const linkedId = guest.mustSitWith ?? guest.coupleWith;
    const nextAssign: Record<string, string[]> = {};
    for (const [tid, ids] of Object.entries(assignment)) nextAssign[tid] = [...ids];
    let targetId: string | undefined;
    if (linkedId) {
      for (const [tid, ids] of Object.entries(nextAssign)) {
        const cap = hall.tables.find((t) => t.id === tid)?.capacity ?? 8;
        if (ids.includes(linkedId) && ids.length < cap) {
          targetId = tid;
          break;
        }
      }
    }
    if (!targetId) {
      targetId =
        hall.tables.find((t) => (nextAssign[t.id] ?? []).length < t.capacity)?.id ??
        hall.tables[0]?.id;
    }
    if (targetId) nextAssign[targetId] = [...(nextAssign[targetId] ?? []), guest.id];
    setAssignment(nextAssign);
    setStatusMsg(`Added "${guest.name}" (${guest.id}) to ${targetId ?? "hall"}.`);
    setErrorMsg("");
  };

  const handleUpdateGuest = (updated: Guest, prevCoupleWith?: string | null) => {
    saveUndo(`edit ${updated.name}`);
    setGuests((prev) =>
      prev.map((g) => {
        if (g.id === updated.id) return updated;
        if (prevCoupleWith && prevCoupleWith !== updated.coupleWith && g.id === prevCoupleWith) {
          return { ...g, coupleWith: null };
        }
        if (updated.coupleWith && g.id === updated.coupleWith) {
          return { ...g, coupleWith: updated.id };
        }
        return g;
      })
    );
    setStatusMsg(`Updated "${updated.name}" (${updated.id}). Use Auto-Fix if links changed.`);
    setErrorMsg("");
  };

  const handleDeleteGuest = (guestId: string) => {
    saveUndo(`delete guest ${guestId}`);
    setGuests((prev) =>
      prev
        .filter((g) => g.id !== guestId)
        .map((g) => ({
          ...g,
          coupleWith: g.coupleWith === guestId ? null : g.coupleWith,
          mustSitWith: g.mustSitWith === guestId ? null : g.mustSitWith,
        }))
    );
    setRelationships((prev) => prev.filter((r) => r.a !== guestId && r.b !== guestId));
    setAssignment((prev) => {
      const next: Record<string, string[]> = {};
      for (const [tId, ids] of Object.entries(prev)) next[tId] = ids.filter((id) => id !== guestId);
      return next;
    });
    setStatusMsg(`Deleted guest ${guestId} and cleaned up their links/rules.`);
    setErrorMsg("");
  };

  // --- Rule / Grudge Handlers ---
  const handleAddRelationship = (rel: Relationship) => {
    saveUndo(`add ${rel.type} rule`);
    const nextRels = [...relationships, rel];
    setRelationships(nextRels);
    // Check immediately if the new rule conflicts with the current seating map
    const check = auditHallDetailed(assignment, hall, guests, nextRels);
    if (check.errorCount > liveAudit.errorCount) {
      setErrorMsg(
        `Rule added — it created ${check.errorCount - liveAudit.errorCount} conflict(s) on the current seating map. Click "Auto-Fix All Conflicts" to resolve.`
      );
      setStatusMsg("");
    } else {
      setStatusMsg(`Added ${rel.type} rule — current layout already satisfies it!`);
      setErrorMsg("");
    }
  };

  const handleDeleteRelationship = (index: number) => {
    saveUndo("remove rule");
    setRelationships((prev) => prev.filter((_, i) => i !== index));
    setStatusMsg("Removed rule.");
    setErrorMsg("");
  };

  const handleUnlinkPair = (aId: string, bId: string) => {
    saveUndo("unlink family pair");
    setGuests((prev) =>
      prev.map((g) => {
        if (g.id === aId) {
          return {
            ...g,
            coupleWith: g.coupleWith === bId ? null : g.coupleWith,
            mustSitWith: g.mustSitWith === bId ? null : g.mustSitWith,
          };
        }
        if (g.id === bId) {
          return {
            ...g,
            coupleWith: g.coupleWith === aId ? null : g.coupleWith,
            mustSitWith: g.mustSitWith === aId ? null : g.mustSitWith,
          };
        }
        return g;
      })
    );
    setStatusMsg("Unlinked pair so the grudge rule is no longer contradictory.");
    setErrorMsg("");
  };

  // --- Table Handlers ---
  const handleAddTable = (table: TableDef, autoPlacedNote?: string) => {
    saveUndo(`add ${table.id}`);
    setHall((prev) => ({ ...prev, tables: [...prev.tables, table] }));
    setAssignment((prev) => ({ ...prev, [table.id]: [] }));
    setRecentlyAddedTableId(table.id);
    window.setTimeout(() => {
      setRecentlyAddedTableId((cur) => (cur === table.id ? null : cur));
    }, 5000);
    setStatusMsg(
      `Placed ${table.id} (${table.capacity} seats) at (${table.x}m, ${table.y}m).${
        autoPlacedNote ? ` ${autoPlacedNote}` : ""
      }`
    );
    setErrorMsg("");
  };

  const handleUpdateTable = (table: TableDef) => {
    saveUndo(`update ${table.id}`);
    setHall((prev) => ({
      ...prev,
      tables: prev.tables.map((t) => (t.id === table.id ? table : t)),
    }));
    setStatusMsg(`Updated table ${table.id} at (${table.x}m, ${table.y}m).`);
    setErrorMsg("");
  };

  const handleDeleteTable = (tableId: string) => {
    if (hall.tables.length <= 1) {
      setErrorMsg("At least one table must remain in the hall.");
      return;
    }
    saveUndo(`delete ${tableId}`);
    const remainingTables = hall.tables.filter((t) => t.id !== tableId);
    setHall((prev) => ({ ...prev, tables: remainingTables }));
    setPinnedTableIds((prev) => {
      const next = new Set(prev);
      next.delete(tableId);
      return next;
    });
    setAssignment((prev) => {
      const orphaned = prev[tableId] ?? [];
      const next: Record<string, string[]> = {};
      for (const t of remainingTables) next[t.id] = [...(prev[t.id] ?? [])];
      for (const gid of orphaned) {
        const spot = remainingTables.find((t) => next[t.id].length < t.capacity) ?? remainingTables[0];
        next[spot.id].push(gid);
      }
      return next;
    });
    setStatusMsg(`Deleted table ${tableId}.`);
    setErrorMsg("");
  };

  const handleMoveTable = (tableId: string, x: number, y: number, syncTags: boolean) => {
    saveUndo(`move ${tableId}`);
    const nextHall: HallLayout = {
      ...hall,
      tables: hall.tables.map((t) =>
        t.id === tableId
          ? { ...t, x, y, tags: syncTags ? deriveTagsFromPosition(x, y, hall) : t.tags }
          : t
      ),
    };
    setHall(nextHall);
    const check = auditHallDetailed(assignment, nextHall, guests, relationships);
    if (check.errorCount > liveAudit.errorCount) {
      setErrorMsg(
        `Moving ${tableId} introduced conflict(s) (overlap or extreme-grudge proximity). Click "Auto-Fix All Conflicts" or "Undo".`
      );
      setStatusMsg("");
    } else {
      setStatusMsg(`Moved ${tableId} to (${x}m, ${y}m)${syncTags ? " & synced zone tags" : ""}.`);
      setErrorMsg("");
    }
  };

  const handleUpdateTableTags = (tableId: string, tags: string[]) => {
    setHall((prev) => ({
      ...prev,
      tables: prev.tables.map((t) => (t.id === tableId ? { ...t, tags } : t)),
    }));
  };

  const handleSnapTable = (tableId: string) => {
    const t = hall.tables.find((x) => x.id === tableId);
    if (!t) return;
    saveUndo(`snap ${tableId}`);
    const spot = findSmartTablePosition(hall, t.tags, t.id, layoutPreset);
    setHall((prev) => ({
      ...prev,
      tables: prev.tables.map((x) => (x.id === tableId ? { ...x, x: spot.x, y: spot.y } : x)),
    }));
    setRecentlyAddedTableId(tableId);
    window.setTimeout(() => {
      setRecentlyAddedTableId((cur) => (cur === tableId ? null : cur));
    }, 3500);
    setStatusMsg(`Snapped ${tableId} to (${spot.x}m, ${spot.y}m) — ${spot.note}`);
    setErrorMsg("");
  };

  const handleAutoArrange = (preset: LayoutPreset) => {
    saveUndo(`arrange ${preset}`);
    setLayoutPreset(preset);
    const nextHall = autoArrangeTablesByPreferences(hall, preset, assignment, guests);
    setHall(nextHall);
    const check = auditHallDetailed(assignment, nextHall, guests, relationships);
    const names: Record<LayoutPreset, string> = {
      smart: "Preference Aisle",
      banquet: "Grand Banquet",
      u_shape: "Mandap U-Shape",
    };
    if (check.errorCount > 0) {
      setErrorMsg(
        `Arranged into "${names[preset]}" — ${check.errorCount} conflict(s) detected at new distances. Click "Auto-Fix All Conflicts" to re-seat cleanly.`
      );
      setStatusMsg("");
    } else {
      setStatusMsg(`Arranged ${hall.tables.length} tables into "${names[preset]}" with zero conflicts.`);
      setErrorMsg("");
    }
  };

  // --- Move Guests & Auto-Fix Conflict Handlers ---
  const handleMoveGuests = (guestIds: string[], toTableId: string) => {
    saveUndo(`move ${guestIds.length} guest(s) to ${toTableId}`);
    const movedSet = new Set(guestIds);
    setAssignment((prev) => {
      const next: Record<string, string[]> = {};
      for (const [tId, ids] of Object.entries(prev)) {
        next[tId] = ids.filter((id) => !movedSet.has(id));
      }
      next[toTableId] = [...(next[toTableId] ?? []), ...guestIds];
      return next;
    });
  };

  const handleAutoFixAll = () => {
    saveUndo("Auto-Fix all conflicts");
    const res = autoResolveConflicts(assignment, hall, guests, relationships, pinnedTableIds);
    setAssignment(res.assignment);
    if (res.afterErrors === 0) {
      setStatusMsg(res.summary);
      setErrorMsg("");
    } else {
      setErrorMsg(res.summary);
      setStatusMsg("");
    }
  };

  const handleAutoFixTable = (tableId: string) => {
    saveUndo(`Auto-Fix ${tableId}`);
    const res = autoResolveConflicts(
      assignment,
      hall,
      guests,
      relationships,
      pinnedTableIds,
      tableId
    );
    setAssignment(res.assignment);
    if (res.afterErrors === 0) {
      setStatusMsg(res.summary);
      setErrorMsg("");
    } else {
      setErrorMsg(res.summary);
      setStatusMsg("");
    }
  };

  const handleStartBlank = () => {
    saveUndo("clear hall");
    const emptyMap: Record<string, string[]> = {};
    for (const t of hall.tables) emptyMap[t.id] = [];
    setWeddingId(`custom-${Date.now()}`);
    setGuests([]);
    setRelationships([]);
    setAssignment(emptyMap);
    setPinnedTableIds(new Set());
    setSolveResp(null);
    setStatusMsg("Cleared all guests and rules. Add your own in Data Studio.");
    setErrorMsg("");
  };

  const handleLoadDemo = () => {
    saveUndo("reload demo");
    const cleanHall = autoArrangeTablesByPreferences(sampleWedding.hall as HallLayout, "smart");
    const demoGuests = sampleWedding.guests as Guest[];
    const demoRels = sampleWedding.relationships as Relationship[];
    setWeddingId(sampleWedding.weddingId);
    setLayoutPreset("smart");
    setHall(cleanHall);
    setGuests(demoGuests);
    setRelationships(demoRels);
    setAssignment(buildSmartInitialMap(cleanHall, demoGuests, demoRels));
    setPinnedTableIds(new Set());
    setSolveResp(null);
    setStatusMsg("Reloaded 400-guest demo wedding with clean conflict-free seating.");
    setErrorMsg("");
  };

  const handleTogglePin = (tableId: string) => {
    setPinnedTableIds((prev) => {
      const next = new Set(prev);
      if (next.has(tableId)) next.delete(tableId);
      else next.add(tableId);
      return next;
    });
  };

  const handleGenerate = async (respectPins: boolean) => {
    if (guests.length === 0) {
      setErrorMsg("Add at least one guest before running the solver.");
      return;
    }

    // Pre-solve gate: prevent calling AWS with impossible contradictions or conflicted pinned tables
    if (liveAudit.hasContradiction) {
      setErrorMsg(
        "Resolve contradictory rule(s) in the Conflict Center before running the AWS solver."
      );
      return;
    }
    if (respectPins && pinnedTableIds.size > 0) {
      const pinnedErrors = liveAudit.issues.filter(
        (i) =>
          (i.kind === "HARD_GRUDGE" || i.kind === "EXTREME_GRUDGE" || i.kind === "OVER_CAPACITY") &&
          i.tableIds.every((tid) => pinnedTableIds.has(tid))
      );
      if (pinnedErrors.length > 0) {
        setErrorMsg(
          `Locked table(s) contain conflicts (${pinnedErrors[0].message}). Unlock or Auto-Fix those pinned table(s) before Re-Solve.`
        );
        return;
      }
    }

    setErrorMsg("");
    setStatusMsg(
      respectPins
        ? "Re-solving unpinned tables via AWS Step Functions..."
        : "Running parallel Rust SA + OR-Tools CP-SAT workers via AWS Step Functions..."
    );
    setSolving(true);
    try {
      const pinnedTables: Record<string, string[]> = {};
      if (respectPins) {
        pinnedTableIds.forEach((tId) => {
          if (assignment[tId]) pinnedTables[tId] = assignment[tId];
        });
      }

      const resp = await runSolve({
        weddingId,
        hall,
        guests,
        relationships,
        pinnedTables: respectPins ? pinnedTables : {},
      });
      setSolveResp(resp);
      setActivePlanIdx(0);
      // Keep the EXACT table coordinates the AWS solver used so verified distances stay valid!
      setAssignment(resp.topPlans[0].assignment);
      setUndoSnap(null);
      setStatusMsg(
        `Done! ${resp.summaryStats.workersSucceeded} workers evaluated ${resp.summaryStats.totalIterations.toLocaleString()} swaps.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to run solver");
      setStatusMsg("");
    } finally {
      setSolving(false);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseGuestsCsv(text);
      if (!parsed.length) throw new Error("CSV contains no valid guest rows.");
      saveUndo("import CSV");
      setGuests(parsed);
      setRelationships([]);
      setAssignment(buildSmartInitialMap(hall, parsed, []));
      setSolveResp(null);
      setWeddingId(`custom-${Date.now()}`);
      if (cloudConnected) {
        await uploadData({
          path: ({ identityId }) => `uploads/${identityId}/${Date.now()}-${file.name}`,
          data: file,
        }).result;
      }
      setStatusMsg(
        `Imported ${parsed.length} guests from ${file.name} with smart Fevicol seating${cloudConnected ? " (backed up to S3)" : ""}.`
      );
      setErrorMsg("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "CSV upload failed");
    }
  };

  const handleSaveCloud = async () => {
    setErrorMsg("");
    try {
      const saved = await saveWedding({
        weddingId,
        title: `Shaadi Plan (${guests.length} guests)`,
        hall,
        guests,
        relationships,
      });
      setWeddingId(saved.weddingId);
      setStatusMsg(`Saved "${saved.title}" to DynamoDB.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Save failed");
    }
  };

  const handleExportCsv = () => {
    const csv = exportPlanToCsv(assignment, guests);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${weddingId}-seating-chart.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-slate-950/85 backdrop-blur-md">
        <div className="mx-auto max-w-360 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-emerald-500 shadow-lg shadow-indigo-950/60">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.2">
                <circle cx="12" cy="12" r="6" />
                <circle cx="12" cy="3" r="1.5" />
                <circle cx="12" cy="21" r="1.5" />
                <circle cx="3" cy="12" r="1.5" />
                <circle cx="21" cy="12" r="1.5" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-bold tracking-tight text-white truncate">
                Shaadi Seating Solver
              </h1>
              <p className="text-[11px] text-slate-400 truncate">
                {guests.length} Guests · {hall.tables.length} Tables · {relationships.length} Rules
                {!cloudConnected && (
                  <span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                    Local Preview
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {undoSnap && (
              <button
                onClick={handleUndo}
                className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 transition"
                title={`Undo: ${undoSnap.label}`}
              >
                Undo
              </button>
            )}
            <input ref={fileRef} type="file" accept=".csv" onChange={handleCsvUpload} className="hidden" />
            <button onClick={() => fileRef.current?.click()} className="rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition">
              Import
            </button>
            <button onClick={handleExportCsv} className="rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition">
              Export
            </button>
            {cloudConnected && (
              <button onClick={handleSaveCloud} className="rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition">
                Save
              </button>
            )}
            <button
              disabled={solving || !cloudConnected}
              onClick={() => handleGenerate(false)}
              className="rounded-lg bg-gradient-to-r from-indigo-600 to-indigo-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-md shadow-indigo-950/60 hover:from-indigo-500 hover:to-indigo-400 disabled:opacity-40 transition"
            >
              {solving ? "Solving..." : "Generate Plan"}
            </button>
            <button
              disabled={solving || !cloudConnected || pinnedTableIds.size === 0}
              onClick={() => handleGenerate(true)}
              className="rounded-lg border border-amber-500/40 bg-amber-500/20 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/30 disabled:opacity-35 transition"
            >
              Re-Solve ({pinnedTableIds.size})
            </button>
            {onSignOut && (
              <button onClick={onSignOut} className="rounded-lg border border-slate-800 px-2.5 py-1.5 text-xs text-slate-400 hover:text-white transition" title={userEmail}>
                Sign Out
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-360 px-4 py-5 space-y-5">
        {errorMsg && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/50 bg-rose-950/50 px-4 py-2.5 text-xs text-rose-200">
            <span>{errorMsg}</span>
            <button onClick={() => setErrorMsg("")} className="opacity-70 hover:opacity-100">✕</button>
          </div>
        )}
        {statusMsg && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-950/40 px-4 py-2.5 text-xs text-emerald-200">
            <span>{statusMsg}</span>
            <button onClick={() => setStatusMsg("")} className="opacity-70 hover:opacity-100">✕</button>
          </div>
        )}

        {/* Live Real-Time KPI Telemetry Strip */}
        <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {[
            { label: "Guests", val: `${guests.length}`, sub: `${liveKpis.totalSeats} total chairs`, tone: "text-white" },
            { label: "Open Chairs", val: `${liveKpis.freeSeats}`, sub: liveKpis.freeSeats < 0 ? "Add a table!" : "Available", tone: liveKpis.freeSeats < 0 ? "text-rose-300" : "text-sky-300" },
            { label: "Hard Conflicts", val: `${liveAudit.errorCount}`, sub: `${liveAudit.warningCount} warning(s)`, tone: liveAudit.errorCount === 0 ? "text-emerald-300" : "text-rose-300" },
            { label: "Fevicol Blocks", val: solveResp ? `${solveResp.summaryStats.totalBlocks}` : "—", sub: solveResp ? `${solveResp.summaryStats.compressionRatio}x speedup` : "Run solver", tone: "text-indigo-300" },
            { label: "Elderly → Food", val: liveKpis.elderAvgFood !== null ? `${liveKpis.elderAvgFood.toFixed(1)}m` : "—", sub: "Avg walking dist", tone: "text-amber-300" },
            { label: "Parallel Swaps", val: solveResp ? solveResp.summaryStats.totalIterations.toLocaleString() : "—", sub: solveResp ? `${solveResp.summaryStats.workersSucceeded} workers` : "Ready", tone: "text-emerald-300" },
          ].map((k) => (
            <div key={k.label} className="rounded-xl border border-slate-800/90 bg-slate-900/60 px-3.5 py-2.5 backdrop-blur">
              <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">{k.label}</div>
              <div className={`text-lg font-bold tracking-tight mt-0.5 ${k.tone}`}>{k.val}</div>
              <div className="text-[10px] text-slate-500">{k.sub}</div>
            </div>
          ))}
        </section>

        {/* Top-3 Champion Plans Ribbon */}
        {solveResp && (
          <section className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {solveResp.topPlans.map((plan, idx) => {
                const selected = idx === activePlanIdx;
                const accents = [
                  "from-indigo-500/20 to-slate-900/80 border-indigo-400/70",
                  "from-emerald-500/20 to-slate-900/80 border-emerald-400/70",
                  "from-amber-500/20 to-slate-900/80 border-amber-400/70",
                ];
                return (
                  <button
                    key={plan.rank}
                    onClick={() => {
                      setActivePlanIdx(idx);
                      // Preserve solver-verified table coordinates!
                      setAssignment(plan.assignment);
                    }}
                    className={`text-left rounded-2xl border p-4 transition-all ${
                      selected
                        ? `bg-gradient-to-br ${accents[idx]} shadow-lg shadow-slate-950/50`
                        : "border-slate-800 bg-slate-900/60 hover:border-slate-600"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-300">
                        Option {plan.rank} · {plan.solverEngine}
                      </span>
                      <span className="rounded-full bg-emerald-500/15 border border-emerald-500/35 px-2 py-0.5 text-[10px] font-mono text-emerald-300">
                        {plan.breakdown.hardGrudgeViolations} hard clashes
                      </span>
                    </div>
                    <div className="text-base font-bold text-white">{plan.title}</div>
                    <p className="text-xs text-slate-300 mt-1">{plan.tagline}</p>
                  </button>
                );
              })}
            </div>

            {activePlan && (
              <div className="rounded-2xl border border-slate-800 bg-slate-900/50 px-4 py-3 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 mb-1">
                    Peace Proof Highlights
                  </h2>
                  <ul className="space-y-0.5 text-xs text-slate-200 list-disc list-inside">
                    {activePlan.peaceProof.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <div className="rounded-lg bg-slate-950/90 px-3 py-1.5 border border-slate-800">
                    <span className="text-slate-400 mr-1.5">Min Enemy Gap:</span>
                    <strong className="font-mono text-emerald-300">{activePlan.breakdown.minEnemyDistM.toFixed(1)}m</strong>
                  </div>
                  <div className="rounded-lg bg-slate-950/90 px-3 py-1.5 border border-slate-800">
                    <span className="text-slate-400 mr-1.5">Friends Together:</span>
                    <strong className="font-mono text-sky-300">{activePlan.breakdown.friendPairsTogether}</strong>
                  </div>
                  <div className="rounded-lg bg-slate-950/90 px-3 py-1.5 border border-slate-800">
                    <span className="text-slate-400 mr-1.5">Family Score:</span>
                    <strong className="font-mono text-indigo-300">{activePlan.breakdown.familyClusterScore}</strong>
                  </div>
                </div>
              </div>
            )}

            {solveResp.warnings.length > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-2 text-xs text-amber-200">
                <strong>Pre-Flight Warnings:</strong> {solveResp.warnings.join(" · ")}
              </div>
            )}
          </section>
        )}

        <ManualDataPanel
          hall={hall}
          layoutPreset={layoutPreset}
          guests={guests}
          relationships={relationships}
          focusTabSignal={focusTabSignal}
          onAddGuest={handleAddGuest}
          onUpdateGuest={handleUpdateGuest}
          onDeleteGuest={handleDeleteGuest}
          onAddRelationship={handleAddRelationship}
          onDeleteRelationship={handleDeleteRelationship}
          onAddTable={handleAddTable}
          onUpdateTable={handleUpdateTable}
          onDeleteTable={handleDeleteTable}
          onStartBlank={handleStartBlank}
          onLoadDemo={handleLoadDemo}
        />

        <section className="rounded-2xl border border-slate-800/90 bg-slate-900/50 p-4 shadow-xl shadow-slate-950/50">
          <HallMap
            hall={hall}
            guests={guests}
            relationships={relationships}
            assignment={assignment}
            pinnedTableIds={pinnedTableIds}
            layoutPreset={layoutPreset}
            recentlyAddedTableId={recentlyAddedTableId}
            blockConflictingDrops={blockConflictingDrops}
            moveGroupTogether={moveGroupTogether}
            onToggleBlockDrops={setBlockConflictingDrops}
            onToggleMoveGroup={setMoveGroupTogether}
            onTogglePin={handleTogglePin}
            onMoveGuests={handleMoveGuests}
            onMoveTable={handleMoveTable}
            onUpdateTableTags={handleUpdateTableTags}
            onAutoArrange={handleAutoArrange}
            onSnapTable={handleSnapTable}
            onAutoFixAll={handleAutoFixAll}
            onAutoFixTable={handleAutoFixTable}
            onRemoveRelationship={handleDeleteRelationship}
            onUnlinkPair={handleUnlinkPair}
            onRequestAddTable={() =>
              setFocusTabSignal((prev) => ({ tab: "tables", nonce: (prev?.nonce ?? 0) + 1 }))
            }
          />
        </section>
      </main>
    </div>
  );
}