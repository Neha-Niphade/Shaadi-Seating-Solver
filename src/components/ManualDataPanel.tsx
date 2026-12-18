import React, { useMemo, useState } from "react";
import type {
  AgeGroup,
  Guest,
  HallLayout,
  Relationship,
  RelationshipType,
  Side,
  TableDef,
} from "../../amplify/functions/shared/types";

type ManualRelType = Exclude<RelationshipType, "MUST_NEIGHBOR">;
type TabKey = "guests" | "rules" | "tables";

const GUEST_NEEDS = ["near_food", "quiet", "wheelchair", "easy_exit"] as const;
const TABLE_TAGS = ["near_food", "quiet", "ground", "easy_exit", "near_dj", "young_vibe"] as const;

interface ManualDataPanelProps {
  hall: HallLayout;
  guests: Guest[];
  relationships: Relationship[];
  onAddGuest: (guest: Guest) => void;
  onUpdateGuest: (guest: Guest, prevCoupleWith?: string | null) => void;
  onDeleteGuest: (guestId: string) => void;
  onAddRelationship: (rel: Relationship) => void;
  onDeleteRelationship: (index: number) => void;
  onAddTable: (table: TableDef) => void;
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

export const ManualDataPanel: React.FC<ManualDataPanelProps> = ({
  hall,
  guests,
  relationships,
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
  const [open, setOpen] = useState(true);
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
  const [tX, setTX] = useState("20");
  const [tY, setTY] = useState("15");
  const [tTags, setTTags] = useState<string[]>([]);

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

  const toggleItem = (list: string[], value: string) =>
    list.includes(value) ? list.filter((x) => x !== value) : [...list, value];

  // --- Guest handlers ---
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

    const guest: Guest = {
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

    if (editingGuestId) {
      onUpdateGuest(guest, prevCoupleWith);
    } else {
      onAddGuest(guest);
    }
    resetGuestForm();
  };

  // --- Rule handlers ---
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
    const ga = guestById.get(rA);
    const gb = guestById.get(rB);
    const directlyGlued =
      ga?.coupleWith === rB ||
      gb?.coupleWith === rA ||
      ga?.mustSitWith === rB ||
      gb?.mustSitWith === rA;

    if (directlyGlued && (rType === "HARD_GRUDGE" || rType === "EXTREME_GRUDGE")) {
      setFormError(
        `${ga?.name ?? rA} and ${gb?.name ?? rB} are glued together as couple/parent-kid. Remove that link first before adding a hard/extreme grudge.`
      );
      return;
    }

    const weight = Math.max(1, Math.round(Number(rWeight) || 1));
    onAddRelationship({
      a: rA,
      b: rB,
      type: rType,
      weight,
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
    setTX("20");
    setTY("15");
    setTTags([]);
    setFormError("");
  };

  const startEditTable = (t: TableDef) => {
    setEditingTableId(t.id);
    setTId(t.id);
    setTCap(String(t.capacity));
    setTX(String(t.x));
    setTY(String(t.y));
    setTTags([...t.tags]);
    setFormError("");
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
    const x = Number(tX);
    const y = Number(tY);
    if (Number.isNaN(capacity) || capacity < 1 || capacity > 30) {
      setFormError("Table capacity must be between 1 and 30.");
      return;
    }
    if (
      Number.isNaN(x) ||
      Number.isNaN(y) ||
      x < 0 ||
      x > hall.hall.width ||
      y < 0 ||
      y > hall.hall.height
    ) {
      setFormError(`Position must be inside hall bounds (0–${hall.hall.width}m x 0–${hall.hall.height}m).`);
      return;
    }

    const table: TableDef = { id, capacity, x, y, tags: tTags };
    if (editingTableId) {
      onUpdateTable(table);
    } else {
      onAddTable(table);
    }
    resetTableForm();
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70">
      {/* Panel Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setOpen((o) => !o)}
            className="text-sm font-semibold text-white hover:text-indigo-300"
          >
            {open ? "▾" : "▸"} Manual Entry: Guests, Grudges &amp; Tables
          </button>
          <span className="text-xs text-slate-400">
            ({guests.length} guests • {relationships.length} rules • {hall.tables.length} tables)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onStartBlank}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-rose-500/60 hover:text-rose-200"
          >
            Start Blank
          </button>
          <button
            onClick={onLoadDemo}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 hover:border-indigo-500/60 hover:text-indigo-200"
          >
            Reload 400-Guest Demo
          </button>
        </div>
      </div>

      {open && (
        <div className="p-4 space-y-4">
          {/* Tabs */}
          <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
            {[
              { key: "guests" as TabKey, label: `Guests (${guests.length})` },
              { key: "rules" as TabKey, label: `Rules & Grudges (${relationships.length})` },
              { key: "tables" as TabKey, label: `Hall & Tables (${hall.tables.length})` },
            ].map((item) => (
              <button
                key={item.key}
                onClick={() => {
                  setTab(item.key);
                  setFormError("");
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  tab === item.key
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-950 text-slate-300 border border-slate-800 hover:border-slate-600"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {formError && (
            <div className="rounded-lg border border-rose-500/60 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
              {formError}
            </div>
          )}

          {/* ==================== GUESTS TAB ==================== */}
          {tab === "guests" && (
            <div className="space-y-4">
              <form
                onSubmit={submitGuest}
                className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-3"
              >
                <div className="text-xs font-semibold text-indigo-300">
                  {editingGuestId ? `Editing Guest ${editingGuestId}` : "Add New Guest"}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                  <input
                    type="text"
                    placeholder="Full name *"
                    value={gName}
                    onChange={(e) => setGName(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none lg:col-span-2"
                  />
                  <input
                    type="number"
                    min={0}
                    max={120}
                    placeholder="Age (optional)"
                    value={gAge}
                    onChange={(e) => setGAge(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                  <select
                    value={gAgeGroup}
                    onChange={(e) => setGAgeGroup(e.target.value as AgeGroup)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="adult">Adult</option>
                    <option value="elderly">Elderly</option>
                    <option value="kid">Kid</option>
                  </select>
                  <select
                    value={gSide}
                    onChange={(e) => setGSide(e.target.value as Side)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="groom">Groom Side</option>
                    <option value="bride">Bride Side</option>
                    <option value="both">Both Sides</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Family group (e.g. Sharma_Core)"
                    value={gFamily}
                    onChange={(e) => setGFamily(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  <label className="text-[11px] text-slate-400 space-y-1">
                    <span>Partner / Couple With (glued together)</span>
                    <select
                      value={gCoupleWith}
                      onChange={(e) => setGCoupleWith(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                    >
                      <option value="">None</option>
                      {sortedGuests
                        .filter((g) => g.id !== editingGuestId)
                        .map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.id} • {g.familyGroup})
                          </option>
                        ))}
                    </select>
                  </label>

                  <label className="text-[11px] text-slate-400 space-y-1">
                    <span>Must Sit With (e.g., parent for kid)</span>
                    <select
                      value={gMustSitWith}
                      onChange={(e) => setGMustSitWith(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                    >
                      <option value="">None</option>
                      {sortedGuests
                        .filter((g) => g.id !== editingGuestId)
                        .map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.id} • {g.familyGroup})
                          </option>
                        ))}
                    </select>
                  </label>

                  <div className="text-[11px] text-slate-400 space-y-1">
                    <span>Special Needs</span>
                    <div className="flex flex-wrap gap-2 pt-1">
                      {GUEST_NEEDS.map((need) => (
                        <label key={need} className="inline-flex items-center gap-1 text-xs text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={gNeeds.includes(need)}
                            onChange={() => setGNeeds((prev) => toggleItem(prev, need))}
                            className="accent-indigo-500"
                          />
                          {need}
                        </label>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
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
                  className="w-full sm:w-80 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
                <div className="max-h-60 overflow-auto rounded-lg border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-900 text-slate-400">
                      <tr>
                        <th className="px-3 py-2">ID</th>
                        <th className="px-3 py-2">Name</th>
                        <th className="px-3 py-2">Age / Group</th>
                        <th className="px-3 py-2">Side / Family</th>
                        <th className="px-3 py-2">Links &amp; Needs</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 bg-slate-950/60">
                      {filteredGuests.map((g) => (
                        <tr key={g.id} className="hover:bg-slate-900/60">
                          <td className="px-3 py-1.5 font-mono text-slate-400">{g.id}</td>
                          <td className="px-3 py-1.5 font-medium text-slate-100">{g.name}</td>
                          <td className="px-3 py-1.5 text-slate-300">
                            {g.age !== undefined ? `${g.age}y • ` : ""}
                            {g.ageGroup}
                          </td>
                          <td className="px-3 py-1.5 text-slate-300">
                            {g.side} • {g.familyGroup}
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
                            <button
                              onClick={() => startEditGuest(g)}
                              className="text-indigo-400 hover:underline"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => onDeleteGuest(g.id)}
                              className="text-rose-400 hover:underline"
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                      {filteredGuests.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
                            No guests match. Add a guest above or reload the demo dataset.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ==================== RULES & GRUDGES TAB ==================== */}
          {tab === "rules" && (
            <div className="space-y-4">
              <form
                onSubmit={submitRule}
                className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-3"
              >
                <div className="text-xs font-semibold text-indigo-300">
                  Add Relationship or Grudge Rule
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  <select
                    value={rA}
                    onChange={(e) => setRA(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="">Select Guest A *</option>
                    {sortedGuests.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.id})
                      </option>
                    ))}
                  </select>

                  <select
                    value={rB}
                    onChange={(e) => setRB(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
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
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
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
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />

                  <input
                    type="text"
                    placeholder="Note (e.g. 2009 dispute)"
                    value={rNote}
                    onChange={(e) => setRNote(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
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
                  className="w-full sm:w-80 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
                <div className="max-h-60 overflow-auto rounded-lg border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-900 text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Guest A</th>
                        <th className="px-3 py-2">Guest B</th>
                        <th className="px-3 py-2">Type</th>
                        <th className="px-3 py-2">Weight</th>
                        <th className="px-3 py-2">Note</th>
                        <th className="px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 bg-slate-950/60">
                      {filteredRules.map(({ rel, idx }) => (
                        <tr key={`${rel.a}-${rel.b}-${idx}`} className="hover:bg-slate-900/60">
                          <td className="px-3 py-1.5 text-slate-100">
                            {guestById.get(rel.a)?.name ?? rel.a}
                          </td>
                          <td className="px-3 py-1.5 text-slate-100">
                            {guestById.get(rel.b)?.name ?? rel.b}
                          </td>
                          <td className="px-3 py-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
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
                            <button
                              onClick={() => onDeleteRelationship(idx)}
                              className="text-rose-400 hover:underline"
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                      {filteredRules.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-3 py-4 text-center text-slate-500">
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

          {/* ==================== TABLES TAB ==================== */}
          {tab === "tables" && (
            <div className="space-y-4">
              <form
                onSubmit={submitTable}
                className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-3"
              >
                <div className="text-xs font-semibold text-indigo-300">
                  {editingTableId ? `Editing Table ${editingTableId}` : "Add New Table"}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <input
                    type="text"
                    placeholder={`ID (default ${nextTableId(hall.tables)})`}
                    value={tId}
                    disabled={Boolean(editingTableId)}
                    onChange={(e) => setTId(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 disabled:opacity-50 focus:border-indigo-500 focus:outline-none"
                  />
                  <input
                    type="number"
                    min={1}
                    max={30}
                    placeholder="Seats"
                    value={tCap}
                    onChange={(e) => setTCap(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                  <input
                    type="number"
                    step="0.5"
                    placeholder="X (meters)"
                    value={tX}
                    onChange={(e) => setTX(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                  <input
                    type="number"
                    step="0.5"
                    placeholder="Y (meters)"
                    value={tY}
                    onChange={(e) => setTY(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-200">
                  <span className="text-[11px] text-slate-400">Zone Tags:</span>
                  {TABLE_TAGS.map((tag) => (
                    <label key={tag} className="inline-flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={tTags.includes(tag)}
                        onChange={() => setTTags((prev) => toggleItem(prev, tag))}
                        className="accent-indigo-500"
                      />
                      {tag}
                    </label>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    {editingTableId ? "Save Table" : "Add Table"}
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

              <div className="max-h-56 overflow-auto rounded-lg border border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-900 text-slate-400">
                    <tr>
                      <th className="px-3 py-2">Table</th>
                      <th className="px-3 py-2">Seats</th>
                      <th className="px-3 py-2">Position (x, y)</th>
                      <th className="px-3 py-2">Tags</th>
                      <th className="px-3 py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 bg-slate-950/60">
                    {hall.tables.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-900/60">
                        <td className="px-3 py-1.5 font-mono text-slate-100">{t.id}</td>
                        <td className="px-3 py-1.5 text-slate-300">{t.capacity}</td>
                        <td className="px-3 py-1.5 text-slate-300">
                          ({t.x}m, {t.y}m)
                        </td>
                        <td className="px-3 py-1.5 text-slate-400">
                          {t.tags.length ? t.tags.join(", ") : "—"}
                        </td>
                        <td className="px-3 py-1.5 text-right whitespace-nowrap space-x-2">
                          <button
                            onClick={() => startEditTable(t)}
                            className="text-indigo-400 hover:underline"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => onDeleteTable(t.id)}
                            className="text-rose-400 hover:underline"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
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