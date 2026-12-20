import type { AgeGroup, Guest, Side } from "../../amplify/functions/shared/types";

/**
 * Lightweight RFC-4180 aware CSV line splitter so names with quotes/commas parse cleanly.
 */
function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

/**
 * Parses uploaded guest CSV matching columns:
 * id,name,ageGroup,age,side,familyGroup,needs,coupleWith,mustSitWith
 * (where `needs` is semicolon/pipe separated e.g. `near_food;quiet`).
 */
export function parseGuestsCsv(csvText: string): Guest[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const col = (name: string) => headers.indexOf(name.toLowerCase());

  const guests: Guest[] = [];
  for (let i = 1; i < lines.length; i++) {
    const row = splitCsvLine(lines[i]);
    const get = (name: string) => {
      const idx = col(name);
      return idx >= 0 ? row[idx] ?? "" : "";
    };

    const id = get("id") || `G${String(i).padStart(3, "0")}`;
    const name = get("name");
    if (!name) continue;

    const rawAgeGroup = get("ageGroup").toLowerCase();
    const ageGroup: AgeGroup =
      rawAgeGroup === "elderly" || rawAgeGroup === "kid" ? rawAgeGroup : "adult";
    const rawSide = get("side").toLowerCase();
    const side: Side = rawSide === "bride" || rawSide === "groom" ? rawSide : "both";
    const needsRaw = get("needs");
    const ageStr = get("age");

    guests.push({
      id,
      name,
      ageGroup,
      age: ageStr ? Number(ageStr) : undefined,
      side,
      familyGroup: get("familyGroup") || "General",
      needs: needsRaw
        ? needsRaw
            .split(/[;|]/)
            .map((n) => n.trim())
            .filter(Boolean)
        : [],
      coupleWith: get("coupleWith") || null,
      mustSitWith: get("mustSitWith") || null,
    });
  }
  return guests;
}

/** Exports final seating plan as a downloadable printable CSV for catering & ushers. */
export function exportPlanToCsv(
  assignment: Record<string, string[]>,
  guests: Guest[]
): string {
  const byId = new Map(guests.map((g) => [g.id, g]));
  const rows: string[] = ["tableId,guestId,name,ageGroup,side,familyGroup,needs"];
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;

  for (const [tableId, guestIds] of Object.entries(assignment).sort()) {
    for (const gid of guestIds) {
      const g = byId.get(gid);
      if (!g) continue;
      rows.push(
        [
          tableId,
          g.id,
          esc(g.name),
          g.ageGroup,
          g.side,
          esc(g.familyGroup),
          esc(g.needs.join(";")),
        ].join(",")
      );
    }
  }
  return rows.join("\n");
}