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
import { exportPlanToCsv, parseGuestsCsv } from "./lib/csvParser";

interface AppProps {
  cloudConnected: boolean;
  userEmail?: string;
  onSignOut?: () => void;
}

function buildFallbackMap(hall: HallLayout, guests: Guest[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of hall.tables) out[t.id] = [];
  let tIdx = 0;
  for (const g of guests) {
    while (tIdx < hall.tables.length && out[hall.tables[tIdx].id].length >= hall.tables[tIdx].capacity) {
      tIdx++;
    }
    if (tIdx >= hall.tables.length) break;
    out[hall.tables[tIdx].id].push(g.id);
  }
  return out;
}

export default function App({ cloudConnected, userEmail, onSignOut }: AppProps) {
  const [weddingId, setWeddingId] = useState<string>(sampleWedding.weddingId);
  const [hall, setHall] = useState<HallLayout>(sampleWedding.hall as HallLayout);
  const [guests, setGuests] = useState<Guest[]>(sampleWedding.guests as Guest[]);
  const [relationships, setRelationships] = useState<Relationship[]>(
    sampleWedding.relationships as Relationship[]
  );

  const [assignment, setAssignment] = useState<Record<string, string[]>>(() =>
    buildFallbackMap(sampleWedding.hall as HallLayout, sampleWedding.guests as Guest[])
  );
  const [pinnedTableIds, setPinnedTableIds] = useState<Set<string>>(new Set());

  const [solveResp, setSolveResp] = useState<SolveResponse | null>(null);
  const [activePlanIdx, setActivePlanIdx] = useState<number>(0);
  const [solving, setSolving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");

  const fileRef = useRef<HTMLInputElement>(null);
  const activePlan: RankedPlan | null = solveResp?.topPlans[activePlanIdx] ?? null;
  const totalSeats = useMemo(() => hall.tables.reduce((s, t) => s + t.capacity, 0), [hall]);

  // --- Manual Guest Handlers (keeps coupleWith links symmetric) ---
  const handleAddGuest = (guest: Guest) => {
    setGuests((prev) => {
      const next = prev.map((g) =>
        guest.coupleWith && g.id === guest.coupleWith ? { ...g, coupleWith: guest.id } : g
      );
      return [...next, guest];
    });
    setAssignment((prev) => {
      const next: Record<string, string[]> = { ...prev };
      const openTable = hall.tables.find((t) => (next[t.id] ?? []).length < t.capacity);
      const targetId = openTable?.id ?? hall.tables[0]?.id;
      if (targetId) next[targetId] = [...(next[targetId] ?? []), guest.id];
      return next;
    });
    setStatusMsg(`Added guest "${guest.name}" (${guest.id}). Re-run solver to optimize.`);
    setErrorMsg("");
  };

  const handleUpdateGuest = (updated: Guest, prevCoupleWith?: string | null) => {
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
    setStatusMsg(`Updated guest "${updated.name}" (${updated.id}). Re-run solver to optimize.`);
    setErrorMsg("");
  };

  const handleDeleteGuest = (guestId: string) => {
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
      for (const [tId, ids] of Object.entries(prev)) {
        next[tId] = ids.filter((id) => id !== guestId);
      }
      return next;
    });
    setStatusMsg(`Deleted guest ${guestId} and cleaned up their links/rules.`);
    setErrorMsg("");
  };

  // --- Manual Rule / Grudge Handlers ---
  const handleAddRelationship = (rel: Relationship) => {
    setRelationships((prev) => [...prev, rel]);
    setStatusMsg(`Added ${rel.type} rule. Re-run solver to apply.`);
    setErrorMsg("");
  };

  const handleDeleteRelationship = (index: number) => {
    setRelationships((prev) => prev.filter((_, i) => i !== index));
    setStatusMsg("Removed rule.");
    setErrorMsg("");
  };

  // --- Manual Table Handlers ---
  const handleAddTable = (table: TableDef) => {
    setHall((prev) => ({ ...prev, tables: [...prev.tables, table] }));
    setAssignment((prev) => ({ ...prev, [table.id]: [] }));
    setStatusMsg(`Added table ${table.id} (${table.capacity} seats).`);
    setErrorMsg("");
  };

  const handleUpdateTable = (table: TableDef) => {
    setHall((prev) => ({
      ...prev,
      tables: prev.tables.map((t) => (t.id === table.id ? table : t)),
    }));
    setStatusMsg(`Updated table ${table.id}.`);
    setErrorMsg("");
  };

  const handleDeleteTable = (tableId: string) => {
    if (hall.tables.length <= 1) {
      setErrorMsg("At least one table must remain in the hall.");
      return;
    }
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

  // --- Reset / Reload Helpers ---
  const handleStartBlank = () => {
    const emptyMap: Record<string, string[]> = {};
    for (const t of hall.tables) emptyMap[t.id] = [];
    setWeddingId(`custom-${Date.now()}`);
    setGuests([]);
    setRelationships([]);
    setAssignment(emptyMap);
    setPinnedTableIds(new Set());
    setSolveResp(null);
    setStatusMsg("Cleared all guests and rules. Add your own manually above.");
    setErrorMsg("");
  };

  const handleLoadDemo = () => {
    const demoHall = sampleWedding.hall as HallLayout;
    const demoGuests = sampleWedding.guests as Guest[];
    setWeddingId(sampleWedding.weddingId);
    setHall(demoHall);
    setGuests(demoGuests);
    setRelationships(sampleWedding.relationships as Relationship[]);
    setAssignment(buildFallbackMap(demoHall, demoGuests));
    setPinnedTableIds(new Set());
    setSolveResp(null);
    setStatusMsg("Reloaded 400-guest demo wedding.");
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

  const handleMoveGuest = (guestId: string, toTableId: string) => {
    setAssignment((prev) => {
      const next: Record<string, string[]> = {};
      for (const [tId, ids] of Object.entries(prev)) {
        next[tId] = ids.filter((id) => id !== guestId);
      }
      next[toTableId] = [...(next[toTableId] ?? []), guestId];
      return next;
    });
  };

  const handleGenerate = async (respectPins: boolean) => {
    if (guests.length === 0) {
      setErrorMsg("Add at least one guest before running the solver.");
      return;
    }
    setErrorMsg("");
    setStatusMsg(
      respectPins
        ? "Re-solving unpinned tables via Step Functions..."
        : "Running 8 Rust SA + 1 OR-Tools CP-SAT workers in parallel..."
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
      setAssignment(resp.topPlans[0].assignment);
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
      setGuests(parsed);
      setAssignment(buildFallbackMap(hall, parsed));
      setSolveResp(null);
      setWeddingId(`custom-${Date.now()}`);
      if (cloudConnected) {
        await uploadData({
          path: ({ identityId }) => `uploads/${identityId}/${Date.now()}-${file.name}`,
          data: file,
        }).result;
      }
      setStatusMsg(
        `Imported ${parsed.length} guests from ${file.name}${cloudConnected ? " (backed up to S3)" : ""}.`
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
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-950/90 backdrop-blur px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-white">
            Shaadi Seating Solver
          </h1>
          <p className="text-xs text-slate-400">
            {guests.length} Guests • {hall.tables.length} Tables ({totalSeats} Seats) • {relationships.length} Rules
            {!cloudConnected && " • Local Preview Mode (deploy `npm run sandbox` for AWS parallel solve)"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" accept=".csv" onChange={handleCsvUpload} className="hidden" />
          <button
            onClick={() => fileRef.current?.click()}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium hover:bg-slate-800"
          >
            Upload CSV
          </button>
          <button
            onClick={handleExportCsv}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium hover:bg-slate-800"
          >
            Export CSV
          </button>
          {cloudConnected && (
            <button
              onClick={handleSaveCloud}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium hover:bg-slate-800"
            >
              Save to DynamoDB
            </button>
          )}
          <button
            disabled={solving || !cloudConnected}
            onClick={() => handleGenerate(false)}
            className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            {solving ? "Solving..." : "Generate Seating Plan"}
          </button>
          <button
            disabled={solving || !cloudConnected || pinnedTableIds.size === 0}
            onClick={() => handleGenerate(true)}
            className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
          >
            Pin &amp; Re-Solve ({pinnedTableIds.size})
          </button>
          {onSignOut && (
            <button
              onClick={onSignOut}
              className="rounded-lg border border-slate-800 px-2.5 py-1.5 text-xs text-slate-400 hover:text-white"
              title={userEmail}
            >
              Sign Out
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-360 p-5 space-y-5">
        {errorMsg && (
          <div className="rounded-lg border border-rose-500/60 bg-rose-950/50 px-4 py-2 text-sm text-rose-200">
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-2 text-sm text-emerald-200">
            {statusMsg}
          </div>
        )}

        {/* 100% Manual Data Entry Panel (Zero AI) */}
        <ManualDataPanel
          hall={hall}
          guests={guests}
          relationships={relationships}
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

        {/* Top-3 Champion Plans Ribbon */}
        {solveResp && (
          <section className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {solveResp.topPlans.map((plan, idx) => (
                <button
                  key={plan.rank}
                  onClick={() => {
                    setActivePlanIdx(idx);
                    setAssignment(plan.assignment);
                  }}
                  className={`text-left rounded-xl border p-4 transition ${
                    idx === activePlanIdx
                      ? "border-indigo-500 bg-indigo-950/40"
                      : "border-slate-800 bg-slate-900/70 hover:border-slate-600"
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs font-bold uppercase tracking-wide text-indigo-300">
                      Option {plan.rank} • {plan.solverEngine}
                    </span>
                    <span className="text-xs font-mono text-emerald-300">
                      {plan.breakdown.hardGrudgeViolations} hard clashes
                    </span>
                  </div>
                  <div className="text-base font-bold text-white">{plan.title}</div>
                  <p className="text-xs text-slate-300 mt-1">{plan.tagline}</p>
                </button>
              ))}
            </div>

            {activePlan && (
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 flex flex-wrap justify-between gap-4">
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-emerald-400 mb-1.5">
                    Peace Proof Highlights
                  </h2>
                  <ul className="space-y-1 text-xs text-slate-200 list-disc list-inside">
                    {activePlan.peaceProof.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center text-xs">
                  <div className="rounded-lg bg-slate-950 px-3 py-2 border border-slate-800">
                    <div className="text-slate-400">Fevicol Blocks</div>
                    <div className="font-bold text-white">
                      {solveResp.summaryStats.totalBlocks} ({solveResp.summaryStats.compressionRatio}x)
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 px-3 py-2 border border-slate-800">
                    <div className="text-slate-400">Total Swaps</div>
                    <div className="font-bold text-indigo-300">
                      {solveResp.summaryStats.totalIterations.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 px-3 py-2 border border-slate-800">
                    <div className="text-slate-400">Min Enemy Gap</div>
                    <div className="font-bold text-emerald-300">
                      {activePlan.breakdown.minEnemyDistM.toFixed(1)}m
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 px-3 py-2 border border-slate-800">
                    <div className="text-slate-400">Elderly Food Dist</div>
                    <div className="font-bold text-amber-300">
                      {activePlan.breakdown.elderlyAvgFoodDistM.toFixed(1)}m
                    </div>
                  </div>
                </div>
              </div>
            )}

            {solveResp.warnings.length > 0 && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-2 text-xs text-amber-200">
                <strong>Pre-Flight Warnings:</strong> {solveResp.warnings.join(" • ")}
              </div>
            )}
          </section>
        )}

        {/* Interactive 2D Hall Map */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <HallMap
            hall={hall}
            guests={guests}
            relationships={relationships}
            assignment={assignment}
            pinnedTableIds={pinnedTableIds}
            onTogglePin={handleTogglePin}
            onMoveGuest={handleMoveGuest}
          />
        </section>
      </main>
    </div>
  );
}