import React, { useEffect, useMemo, useState } from "react";
import type {
  AgeGroup,
  Guest,
  HallLayout,
  Relationship,
  RelationshipType,
  Side,
  TableDef,
} from "../../amplify/functions/shared/types";
import { findContradiction } from "../lib/conflictChecker";
import {
  checkTablePlacement,
  findSmartTablePosition,
  getDistances,
  type LayoutPreset,
} from "../lib/tableLayout";

type ManualRelType = Exclude<RelationshipType, "MUST_NEIGHBOR">;
type TabKey = "guests" | "rules" | "tables";

const GUEST_NEEDS = ["near_food", "quiet", "wheelchair", "easy_exit"] as const;
const TABLE_TAGS = ["near_food", "quiet", "ground", "easy_exit", "near_dj", "young_vibe"] as const;

interface ManualDataPanelProps {
  hall: HallLayout;
  layoutPreset: LayoutPreset;
  guests: Guest[];
  relationships: Relationship[];
  focusTabSignal?: { tab: TabKey; nonce: number } | null;
  onAddGuest: (guest: Guest) => void;
  onUpdateGuest: (guest: Guest, prevCoupleWith?: string | null) => void;
  onDeleteGuest: (guestId: string) => void;
  onAddRelationship: (rel: Relationship) => void;
  onDeleteRelationship: (index: number) => void;
  onAddTable: (table: TableDef, autoPlacedNote?: string) => void;
  onUpdateTable: (table: TableDef) => void;
  onDeleteTable: (tableId: string) => void;
  onStartBlank: () => void;
  onLoadDemo: () => void;
}

function nextGuestId(guests: Guest[]): string {
  let maxNum = 0;
  for (const g of guests) {
    const m = /^G(\d+)$/i.exec(g.id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return `G${String(maxNum + 1).padStart(3, "0")}`;
}

function nextTableId(tables: TableDef[]): string {
  let maxNum = 0;
  for (const t of tables) {
    const m = /^T(\d+)$/i.exec(t.id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return `T${maxNum + 1}`;
}

const inputCls =
  "w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20";

export const ManualDataPanel: React.FC<ManualDataPanelProps> = ({
  hall,
  layoutPreset,
  guests,
  relationships,
  focusTabSignal,
  onAddGuest,
  onUpdateGuest,
  onDeleteGuest,
  onAddRelationship,
  onDeleteRelationship,
  onAddTable,
  onUpdateTable,
  onDeleteTable,
  onStartBlank,
  onLoadDemo,
}) => {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<TabKey>("guests");
  const [formError, setFormError] = useState("");

  // --- Guest form state ---
  const [editingGuestId, setEditingGuestId] = useState<string | null>(null);
  const [prevCoupleWith, setPrevCoupleWith] = useState<string | null>(null);
  const [gName, setGName] = useState("");
  const [gAge, setGAge] = useState("");
  const [gAgeGroup, setGAgeGroup] = useState<AgeGroup>("adult");
  const [gSide, setGSide] = useState<Side>("groom");
  const [gFamily, setGFamily] = useState("");
  const [gNeeds, setGNeeds] = useState<string[]>([]);
  const [gCoupleWith, setGCoupleWith] = useState("");
  const [gMustSitWith, setGMustSitWith] = useState("");
  const [guestSearch, setGuestSearch] = useState("");

  // --- Rule / grudge form state ---
  const [rA, setRA] = useState("");
  const [rB, setRB] = useState("");
  const [rType, setRType] = useState<ManualRelType>("HARD_GRUDGE");
  const [rWeight, setRWeight] = useState("1");
  const [rNote, setRNote] = useState("");
  const [ruleSearch, setRuleSearch] = useState("");

  // --- Table form state ---
  const [editingTableId, setEditingTableId] = useState<string | null>(null);
  const [tId, setTId] = useState("");
  const [tCap, setTCap] = useState("8");
  const [tAutoPlace, setTAutoPlace] = useState(true);
  const [tX, setTX] = useState("20");
  const [tY, setTY] = useState("15");
  const [tTags, setTTags] = useState<string[]>([]);

  useEffect(() => {
    if (focusTabSignal) {
      setTab(focusTabSignal.tab);
      setOpen(true);
    }
  }, [focusTabSignal]);

  const guestById = useMemo(() => new Map(guests.map((g) => [g.id, g])), [guests]);
  const sortedGuests = useMemo(
    () => [...guests].sort((a, b) => a.name.localeCompare(b.name)),
    [guests]
  );

  const filteredGuests = useMemo(() => {
    const q = guestSearch.trim().toLowerCase();
    if (!q) return sortedGuests;
    return sortedGuests.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        g.id.toLowerCase().includes(q) ||
        g.familyGroup.toLowerCase().includes(q) ||
        g.ageGroup.toLowerCase().includes(q)
    );
  }, [sortedGuests, guestSearch]);

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    return relationships
      .map((rel, idx) => ({ rel, idx }))
      .filter(({ rel }) => {
        if (!q) return true;
        const nameA = guestById.get(rel.a)?.name.toLowerCase() ?? "";
        const nameB = guestById.get(rel.b)?.name.toLowerCase() ?? "";
        return (
          nameA.includes(q) ||
          nameB.includes(q) ||
          rel.type.toLowerCase().includes(q) ||
          (rel.note ?? "").toLowerCase().includes(q)
        );
      });
  }, [relationships, ruleSearch, guestById]);

  const suggestedPlacement = useMemo(
    () => findSmartTablePosition(hall, tTags, editingTableId, layoutPreset),
    [hall, tTags, editingTableId, layoutPreset]
  );

  const manualCheck = useMemo(() => {
    if (tAutoPlace) return { valid: true } as const;
    const px = Number(tX);
    const py = Number(tY);
    if (Number.isNaN(px) || Number.isNaN(py)) {
      return { valid: false, reason: "Enter valid numeric X and Y coordinates." };
    }
    return checkTablePlacement(px, py, editingTableId, hall);
  }, [tAutoPlace, tX, tY, editingTableId, hall]);

  const toggleItem = (list: string[], value: string) =>
    list.includes(value) ? list.filter((x) => x !== value) : [...list, value];

  const handleAgeInput = (val: string) => {
    setGAge(val);
    if (val.trim() === "") return;
    const n = Number(val);
    if (!Number.isNaN(n)) {
      if (n <= 10) setGAgeGroup("kid");
      else if (n >= 65) setGAgeGroup("elderly");
      else setGAgeGroup("adult");
    }
  };

  // --- Guest handlers (with transitive contradiction guard!) ---
  const resetGuestForm = () => {
    setEditingGuestId(null);
    setPrevCoupleWith(null);
    setGName("");
    setGAge("");
    setGAgeGroup("adult");
    setGSide("groom");
    setGFamily("");
    setGNeeds([]);
    setGCoupleWith("");
    setGMustSitWith("");
    setFormError("");
  };

  const startEditGuest = (g: Guest) => {
    setEditingGuestId(g.id);
    setPrevCoupleWith(g.coupleWith ?? null);
    setGName(g.name);
    setGAge(g.age !== undefined ? String(g.age) : "");
    setGAgeGroup(g.ageGroup);
    setGSide(g.side);
    setGFamily(g.familyGroup);
    setGNeeds([...g.needs]);
    setGCoupleWith(g.coupleWith ?? "");
    setGMustSitWith(g.mustSitWith ?? "");
    setFormError("");
    setTab("guests");
    setOpen(true);
  };

  const submitGuest = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    const trimmedName = gName.trim();
    if (!trimmedName) {
      setFormError("Guest name is required.");
      return;
    }
    const parsedAge = gAge.trim() === "" ? undefined : Number(gAge);
    if (parsedAge !== undefined && (Number.isNaN(parsedAge) || parsedAge < 0 || parsedAge > 120)) {
      setFormError("Age must be between 0 and 120 (or left blank).");
      return;
    }
    const id = editingGuestId ?? nextGuestId(guests);
    if (gCoupleWith === id || gMustSitWith === id) {
      setFormError("A guest cannot be linked to themselves.");
      return;
    }

    const candidate: Guest = {
      id,
      name: trimmedName,
      ageGroup: gAgeGroup,
      age: parsedAge,
      side: gSide,
      familyGroup: gFamily.trim() || "General",
      needs: gNeeds,
      coupleWith: gCoupleWith || null,
      mustSitWith: gMustSitWith || null,
    };

    // Check transitive contradiction if linking couple/parent-kid
    const hypotheticalGuests = editingGuestId
      ? guests.map((g) => (g.id === id ? candidate : g))
      : [...guests, candidate];
    const contra = findContradiction(hypotheticalGuests, relationships);
    if (contra) {
      setFormError(
        `Contradiction blocked: linking ${candidate.name} merges ${contra.aName} and ${contra.bName}, who have a ${contra.type} rule.`
      );
      return;
    }

    if (editingGuestId) onUpdateGuest(candidate, prevCoupleWith);
    else onAddGuest(candidate);
    resetGuestForm();
  };

  // --- Rule handlers (with transitive contradiction guard!) ---
  const submitRule = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!rA || !rB) {
      setFormError("Select both Guest A and Guest B.");
      return;
    }
    if (rA === rB) {
      setFormError("Guest A and Guest B must be different people.");
      return;
    }

    if (rType === "HARD_GRUDGE" || rType === "EXTREME_GRUDGE") {
      const candidateRel: Relationship = { a: rA, b: rB, type: rType };
      const contra = findContradiction(guests, [candidateRel]);
      if (contra) {
        setFormError(
          `Contradiction blocked: ${contra.aName} and ${contra.bName} are in the same glued Fevicol block (couple / parent-kid chain). Remove that family link first.`
        );
        return;
      }
    }

    onAddRelationship({
      a: rA,
      b: rB,
      type: rType,
      weight: Math.max(1, Math.round(Number(rWeight) || 1)),
      note: rNote.trim() || undefined,
    });
    setRA("");
    setRB("");
    setRWeight("1");
    setRNote("");
  };

  // --- Table handlers ---
  const resetTableForm = () => {
    setEditingTableId(null);
    setTId("");
    setTCap("8");
    setTAutoPlace(true);
    setTX(String(suggestedPlacement.x));
    setTY(String(suggestedPlacement.y));
    setTTags([]);
    setFormError("");
  };

  const startEditTable = (t: TableDef) => {
    setEditingTableId(t.id);
    setTId(t.id);
    setTCap(String(t.capacity));
    setTAutoPlace(false);
    setTX(String(t.x));
    setTY(String(t.y));
    setTTags([...t.tags]);
    setFormError("");
    setTab("tables");
    setOpen(true);
  };

  const submitTable = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    const id = editingTableId ?? (tId.trim() || nextTableId(hall.tables));
    if (!editingTableId && hall.tables.some((t) => t.id === id)) {
      setFormError(`Table ID "${id}" already exists.`);
      return;
    }
    const capacity = Math.round(Number(tCap));
    if (Number.isNaN(capacity) || capacity < 1 || capacity > 24) {
      setFormError("Table capacity must be between 1 and 24 seats.");
      return;
    }

    const finalX = tAutoPlace ? suggestedPlacement.x : Number(tX);
    const finalY = tAutoPlace ? suggestedPlacement.y : Number(tY);
    if (Number.isNaN(finalX) || Number.isNaN(finalY)) {
      setFormError("Enter valid X and Y coordinates.");
      return;
    }
    if (finalX < 0 || finalX > hall.hall.width || finalY < 0 || finalY > hall.hall.height) {
      setFormError(`Position must be inside hall bounds (0–${hall.hall.width}m × 0–${hall.hall.height}m).`);
      return;
    }

    const table: TableDef = { id, capacity, x: finalX, y: finalY, tags: tTags };
    if (editingTableId) onUpdateTable(table);
    else onAddTable(table, tAutoPlace ? suggestedPlacement.note : undefined);
    resetTableForm();
  };

  return (
    <section className="rounded-2xl border border-slate-800/90 bg-slate-900/60 backdrop-blur shadow-lg shadow-slate-950/40 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-900/80 border-b border-slate-800/70">
        <button
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-2.5 text-left group"
        >
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 transition group-hover:bg-indigo-500/25">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-white group-hover:text-indigo-200 transition">
                Data Studio — Guests, Grudges &amp; Tables
              </span>
              <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                {open ? "Hide" : "Expand"}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              {guests.length} guests · {relationships.length} rules · {hall.tables.length} tables · Blocks contradictory rules automatically
            </p>
          </div>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              setTab("tables");
              setOpen(true);
            }}
            className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/20 transition"
          >
            + Add Table
          </button>
          <button
            onClick={onStartBlank}
            className="rounded-lg border border-slate-700/80 bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-300 hover:border-rose-500/60 hover:text-rose-200 transition"
          >
            Start Blank
          </button>
          <button
            onClick={onLoadDemo}
            className="rounded-lg border border-slate-700/80 bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-300 hover:border-indigo-500/60 hover:text-indigo-200 transition"
          >
            Reload Demo
          </button>
        </div>
      </div>

      {open && (
        <div className="p-4 space-y-4">
          <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-950/90 p-1 border border-slate-800">
            {[
              { key: "guests" as TabKey, label: `Guests (${guests.length})` },
              { key: "rules" as TabKey, label: `Rules & Grudges (${relationships.length})` },
              { key: "tables" as TabKey, label: `Tables & Placement (${hall.tables.length})` },
            ].map((item) => (
              <button
                key={item.key}
                onClick={() => {
                  setTab(item.key);
                  setFormError("");
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  tab === item.key
                    ? "bg-indigo-600 text-white shadow-sm shadow-indigo-900/60"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {formError && (
            <div className="rounded-xl border border-rose-500/50 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
              {formError}
            </div>
          )}

          {/* GUESTS TAB */}
          {tab === "guests" && (
            <div className="space-y-4">
              <form
                onSubmit={submitGuest}
                className="rounded-xl border border-slate-800 bg-slate-950/75 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-indigo-300">
                    {editingGuestId ? `Editing Guest ${editingGuestId}` : "Add New Guest"}
                  </span>
                  <span className="text-[11px] text-slate-500">Typing age auto-selects group</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                  <input
                    type="text"
                    placeholder="Full name *"
                    value={gName}
                    onChange={(e) => setGName(e.target.value)}
                    className={`${inputCls} lg:col-span-2`}
                  />
                  <input
                    type="number"
                    min={0}
                    max={120}
                    placeholder="Age (opt.)"
                    value={gAge}
                    onChange={(e) => handleAgeInput(e.target.value)}
                    className={inputCls}
                  />
                  <select
                    value={gAgeGroup}
                    onChange={(e) => setGAgeGroup(e.target.value as AgeGroup)}
                    className={inputCls}
                  >
                    <option value="adult">Adult</option>
                    <option value="elderly">Elderly</option>
                    <option value="kid">Kid</option>
                  </select>
                  <select
                    value={gSide}
                    onChange={(e) => setGSide(e.target.value as Side)}
                    className={inputCls}
                  >
                    <option value="groom">Groom Side</option>
                    <option value="bride">Bride Side</option>
                    <option value="both">Both Sides</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Family (e.g. Sharma_Core)"
                    value={gFamily}
                    onChange={(e) => setGFamily(e.target.value)}
                    className={inputCls}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <label className="text-[11px] text-slate-400 space-y-1">
                    <span>Partner / Couple With (glued together)</span>
                    <select value={gCoupleWith} onChange={(e) => setGCoupleWith(e.target.value)} className={inputCls}>
                      <option value="">None</option>
                      {sortedGuests
                        .filter((g) => g.id !== editingGuestId)
                        .map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.id} · {g.familyGroup})
                          </option>
                        ))}
                    </select>
                  </label>

                  <label className="text-[11px] text-slate-400 space-y-1">
                    <span>Must Sit With (e.g. parent for kid)</span>
                    <select value={gMustSitWith} onChange={(e) => setGMustSitWith(e.target.value)} className={inputCls}>
                      <option value="">None</option>
                      {sortedGuests
                        .filter((g) => g.id !== editingGuestId)
                        .map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.id} · {g.familyGroup})
                          </option>
                        ))}
                    </select>
                  </label>

                  <div className="text-[11px] text-slate-400 space-y-1">
                    <span>Special Needs</span>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {GUEST_NEEDS.map((need) => {
                        const active = gNeeds.includes(need);
                        return (
                          <button
                            key={need}
                            type="button"
                            onClick={() => setGNeeds((prev) => toggleItem(prev, need))}
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition ${
                              active
                                ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                                : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            {need}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="submit"
                    className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 transition"
                  >
                    {editingGuestId ? "Save Changes" : "Add Guest"}
                  </button>
                  {editingGuestId && (
                    <button
                      type="button"
                      onClick={resetGuestForm}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>

              <div className="space-y-2">
                <input
                  type="text"
                  placeholder="Filter guests by name, ID, family, or age group..."
                  value={guestSearch}
                  onChange={(e) => setGuestSearch(e.target.value)}
                  className="w-full sm:w-80 rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
                />
                <div className="max-h-60 overflow-auto rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="px-3 py-2">ID</th>
                        <th className="px-3 py-2">Name</th>
                        <th className="px-3 py-2">Age / Group</th>
                        <th className="px-3 py-2">Side / Family</th>
                        <th className="px-3 py-2">Links &amp; Needs</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 bg-slate-950/60">
                      {filteredGuests.map((g) => (
                        <tr key={g.id} className="hover:bg-slate-900/70 transition">
                          <td className="px-3 py-1.5 font-mono text-slate-500">{g.id}</td>
                          <td className="px-3 py-1.5 font-medium text-slate-100">{g.name}</td>
                          <td className="px-3 py-1.5">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                g.ageGroup === "elderly"
                                  ? "bg-emerald-950 text-emerald-300 border border-emerald-800/60"
                                  : g.ageGroup === "kid"
                                  ? "bg-sky-950 text-sky-300 border border-sky-800/60"
                                  : "bg-slate-800/80 text-slate-300"
                              }`}
                            >
                              {g.age !== undefined ? `${g.age}y · ` : ""}
                              {g.ageGroup}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 text-slate-300">
                            {g.side} · {g.familyGroup}
                          </td>
                          <td className="px-3 py-1.5 text-slate-400">
                            {[
                              g.coupleWith ? `couple: ${guestById.get(g.coupleWith)?.name ?? g.coupleWith}` : "",
                              g.mustSitWith ? `with: ${guestById.get(g.mustSitWith)?.name ?? g.mustSitWith}` : "",
                              g.needs.length ? g.needs.join(", ") : "",
                            ]
                              .filter(Boolean)
                              .join(" | ") || "—"}
                          </td>
                          <td className="px-3 py-1.5 text-right whitespace-nowrap space-x-2">
                            <button onClick={() => startEditGuest(g)} className="text-indigo-400 hover:underline">
                              Edit
                            </button>
                            <button onClick={() => onDeleteGuest(g.id)} className="text-rose-400 hover:underline">
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                      {filteredGuests.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-3 py-5 text-center text-slate-500">
                            No guests match. Add one above or reload the demo dataset.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* RULES & GRUDGES TAB */}
          {tab === "rules" && (
            <div className="space-y-4">
              <form
                onSubmit={submitRule}
                className="rounded-xl border border-slate-800 bg-slate-950/75 p-4 space-y-3"
              >
                <div className="text-xs font-semibold text-indigo-300">
                  Add Relationship or Grudge Rule
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  <select value={rA} onChange={(e) => setRA(e.target.value)} className={inputCls}>
                    <option value="">Select Guest A *</option>
                    {sortedGuests.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.id})
                      </option>
                    ))}
                  </select>

                  <select value={rB} onChange={(e) => setRB(e.target.value)} className={inputCls}>
                    <option value="">Select Guest B *</option>
                    {sortedGuests.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.id})
                      </option>
                    ))}
                  </select>

                  <select
                    value={rType}
                    onChange={(e) => setRType(e.target.value as ManualRelType)}
                    className={inputCls}
                  >
                    <option value="HARD_GRUDGE">HARD_GRUDGE (No same table)</option>
                    <option value="EXTREME_GRUDGE">EXTREME_GRUDGE (&gt; 8m apart)</option>
                    <option value="SOFT_GRUDGE">SOFT_GRUDGE (Avoid if possible)</option>
                    <option value="BEST_FRIENDS">BEST_FRIENDS (Bonus together)</option>
                  </select>

                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={rWeight}
                    onChange={(e) => setRWeight(e.target.value)}
                    placeholder="Weight (1-20)"
                    title="Multiplier for BEST_FRIENDS or SOFT_GRUDGE"
                    className={inputCls}
                  />

                  <input
                    type="text"
                    placeholder="Note (e.g. 2009 dispute)"
                    value={rNote}
                    onChange={(e) => setRNote(e.target.value)}
                    className={inputCls}
                  />
                </div>

                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 transition"
                >
                  Add Rule
                </button>
              </form>

              <div className="space-y-2">
                <input
                  type="text"
                  placeholder="Filter rules by guest name, type, or note..."
                  value={ruleSearch}
                  onChange={(e) => setRuleSearch(e.target.value)}
                  className="w-full sm:w-80 rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
                />
                <div className="max-h-60 overflow-auto rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="px-3 py-2">Guest A</th>
                        <th className="px-3 py-2">Guest B</th>
                        <th className="px-3 py-2">Type</th>
                        <th className="px-3 py-2">Weight</th>
                        <th className="px-3 py-2">Note</th>
                        <th className="px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 bg-slate-950/60">
                      {filteredRules.map(({ rel, idx }) => (
                        <tr key={`${rel.a}-${rel.b}-${idx}`} className="hover:bg-slate-900/70 transition">
                          <td className="px-3 py-1.5 text-slate-100">{guestById.get(rel.a)?.name ?? rel.a}</td>
                          <td className="px-3 py-1.5 text-slate-100">{guestById.get(rel.b)?.name ?? rel.b}</td>
                          <td className="px-3 py-1.5">
                            <span
                              className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                                rel.type === "EXTREME_GRUDGE" || rel.type === "HARD_GRUDGE"
                                  ? "bg-rose-950 text-rose-300 border border-rose-700/50"
                                  : rel.type === "BEST_FRIENDS"
                                  ? "bg-emerald-950 text-emerald-300 border border-emerald-700/50"
                                  : "bg-amber-950 text-amber-300 border border-amber-700/50"
                              }`}
                            >
                              {rel.type}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 text-slate-300">{rel.weight ?? 1}</td>
                          <td className="px-3 py-1.5 text-slate-400">{rel.note ?? "—"}</td>
                          <td className="px-3 py-1.5 text-right">
                            <button onClick={() => onDeleteRelationship(idx)} className="text-rose-400 hover:underline">
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                      {filteredRules.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-3 py-5 text-center text-slate-500">
                            No rules found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TABLES TAB */}
          {tab === "tables" && (
            <div className="space-y-4">
              <form
                onSubmit={submitTable}
                className="rounded-xl border border-slate-800 bg-slate-950/75 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-indigo-300">
                    {editingTableId
                      ? `Editing Table ${editingTableId}`
                      : `Add New Table (default ${nextTableId(hall.tables)})`}
                  </span>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={tAutoPlace}
                      onChange={(e) => {
                        setTAutoPlace(e.target.checked);
                        if (!e.target.checked) {
                          setTX(String(suggestedPlacement.x));
                          setTY(String(suggestedPlacement.y));
                        }
                      }}
                      className="accent-indigo-500"
                    />
                    Auto-place by preferences (no overlaps)
                  </label>
                </div>

                <div className="space-y-1.5">
                  <span className="text-[11px] text-slate-400">
                    Zone Preferences (pick tags — position updates automatically)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {TABLE_TAGS.map((tag) => {
                      const active = tTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setTTags((prev) => toggleItem(prev, tag))}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
                            active
                              ? "border-indigo-400/70 bg-indigo-500/20 text-indigo-200"
                              : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <label className="text-[11px] text-slate-400 space-y-1">
                    <span>Table ID</span>
                    <input
                      type="text"
                      placeholder={nextTableId(hall.tables)}
                      value={tId}
                      disabled={Boolean(editingTableId)}
                      onChange={(e) => setTId(e.target.value)}
                      className={`${inputCls} disabled:opacity-50`}
                    />
                  </label>
                  <label className="text-[11px] text-slate-400 space-y-1">
                    <span>Seats</span>
                    <input
                      type="number"
                      min={1}
                      max={24}
                      value={tCap}
                      onChange={(e) => setTCap(e.target.value)}
                      className={inputCls}
                    />
                  </label>
                  <label className="text-[11px] text-slate-400 space-y-1">
                    <span>X (0–{hall.hall.width}m)</span>
                    <input
                      type="number"
                      step="0.5"
                      disabled={tAutoPlace}
                      value={tAutoPlace ? suggestedPlacement.x : tX}
                      onChange={(e) => setTX(e.target.value)}
                      className={`${inputCls} disabled:opacity-65 disabled:text-emerald-300`}
                    />
                  </label>
                  <label className="text-[11px] text-slate-400 space-y-1">
                    <span>Y (0–{hall.hall.height}m)</span>
                    <input
                      type="number"
                      step="0.5"
                      disabled={tAutoPlace}
                      value={tAutoPlace ? suggestedPlacement.y : tY}
                      onChange={(e) => setTY(e.target.value)}
                      className={`${inputCls} disabled:opacity-65 disabled:text-emerald-300`}
                    />
                  </label>
                </div>

                {tAutoPlace ? (
                  <div
                    className={`rounded-lg border px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                      suggestedPlacement.isTight
                        ? "border-amber-500/40 bg-amber-950/30 text-amber-200"
                        : "border-emerald-500/35 bg-emerald-950/25 text-emerald-200"
                    }`}
                  >
                    <span>
                      Smart spot: <strong>({suggestedPlacement.x}m, {suggestedPlacement.y}m)</strong> ·{" "}
                      {suggestedPlacement.note}
                    </span>
                    <span className="font-mono text-[10px] opacity-90">
                      Food {suggestedPlacement.distances.food}m · DJ {suggestedPlacement.distances.dj}m · Exit {suggestedPlacement.distances.exit}m · Stage {suggestedPlacement.distances.stage}m
                    </span>
                  </div>
                ) : (
                  <div
                    className={`rounded-lg border px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                      manualCheck.valid
                        ? "border-slate-700 bg-slate-900/70 text-slate-300"
                        : "border-rose-500/50 bg-rose-950/40 text-rose-200"
                    }`}
                  >
                    <span>
                      {manualCheck.valid
                        ? "Manual spot is clear of all zones and tables."
                        : `Overlap warning: ${manualCheck.reason}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setTX(String(suggestedPlacement.x));
                        setTY(String(suggestedPlacement.y));
                      }}
                      className="rounded bg-indigo-500/20 border border-indigo-400/40 px-2 py-0.5 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/30"
                    >
                      Snap to Best Spot ({suggestedPlacement.x}, {suggestedPlacement.y})
                    </button>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 transition"
                  >
                    {editingTableId ? "Save Table" : "Add & Place Table"}
                  </button>
                  {editingTableId && (
                    <button
                      type="button"
                      onClick={resetTableForm}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>

              <div className="max-h-60 overflow-auto rounded-xl border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="px-3 py-2">Table</th>
                      <th className="px-3 py-2">Seats</th>
                      <th className="px-3 py-2">Position (x, y)</th>
                      <th className="px-3 py-2">Key Distances</th>
                      <th className="px-3 py-2">Tags</th>
                      <th className="px-3 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 bg-slate-950/60">
                    {hall.tables.map((t) => {
                      const d = getDistances(t.x, t.y, hall);
                      const chk = checkTablePlacement(t.x, t.y, t.id, hall);
                      return (
                        <tr key={t.id} className="hover:bg-slate-900/70 transition">
                          <td className="px-3 py-1.5 font-mono text-slate-100">
                            {t.id}
                            {!chk.valid && (
                              <span
                                title={chk.reason}
                                className="ml-1.5 inline-block h-2 w-2 rounded-full bg-rose-500"
                              />
                            )}
                          </td>
                          <td className="px-3 py-1.5 text-slate-300">{t.capacity}</td>
                          <td className="px-3 py-1.5 text-slate-300 font-mono">
                            ({t.x}m, {t.y}m)
                          </td>
                          <td className="px-3 py-1.5 text-slate-400 font-mono text-[10px]">
                            F:{d.food} · DJ:{d.dj} · E:{d.exit}
                          </td>
                          <td className="px-3 py-1.5 text-slate-400">
                            {t.tags.length ? t.tags.join(", ") : "—"}
                          </td>
                          <td className="px-3 py-1.5 text-right whitespace-nowrap space-x-2">
                            <button onClick={() => startEditTable(t)} className="text-indigo-400 hover:underline">
                              Edit
                            </button>
                            <button onClick={() => onDeleteTable(t.id)} className="text-rose-400 hover:underline">
                              Delete
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};