// Shared TypeScript types for all Lambdas and the React UI

export type AgeGroup = "elderly" | "adult" | "kid";
export type Side = "bride" | "groom" | "both";

export type RelationshipType =
  | "HARD_GRUDGE"    // Never same table (+100,000 penalty)
  | "EXTREME_GRUDGE" // Not even within 8 meters (+10,000 penalty)
  | "SOFT_GRUDGE"    // Mild awkwardness (+500 penalty)
  | "BEST_FRIENDS"   // Happy bonus (-30 * weight)
  | "MUST_NEIGHBOR"; // Auto-added when a huge joint family gets split

export type WeightProfile =
  | "balanced"
  | "zero_drama"
  | "family_cluster"
  | "elders_first";

export interface Point2D {
  x: number; // meters
  y: number; // meters
}

export interface TableDef {
  id: string;
  x: number;
  y: number;
  capacity: number;
  tags: string[]; // e.g. ["near_food", "quiet", "ground", "easy_exit", "near_dj"]
}

export interface HallLayout {
  hall: { width: number; height: number };
  zones: {
    food: Point2D;
    stage: Point2D;
    dj: Point2D;
    exit: Point2D;
  };
  tables: TableDef[];
}

export interface Guest {
  id: string;
  name: string;
  ageGroup: AgeGroup;
  age?: number;
  side: Side;
  familyGroup: string;
  needs: string[];          // e.g. ["near_food", "quiet", "wheelchair", "easy_exit"]
  coupleWith?: string | null;
  mustSitWith?: string | null;
  preferTogether?: boolean;
}

export interface Relationship {
  a: string;                // Guest ID
  b: string;                // Guest ID
  type: RelationshipType;
  weight?: number;
  note?: string;            // e.g. "Stopped speaking in 2009"
}

// One glued "Fevicol Block" (couple, parent+kids, or single person)
export interface SuperNode {
  id: string;
  idx: number;              // Fast integer ID for Rust arrays
  memberIds: string[];
  memberNames: string[];
  size: number;
  hasElderly: boolean;
  hasKid: boolean;
  kidAvgAge: number;        // -1 if no kids
  needs: string[];
  side: Side;
  familyGroup: string;
  familyIdx: number;
  dramaDegree: number;      // How many grudge links this block has
  pinnedTableIdx: number;   // -1 if unlocked; table index if user locked it
}

export interface CompactEdge {
  a: number;                // SuperNode idx
  b: number;                // SuperNode idx
  type: RelationshipType;
  weight: number;
  note?: string;
}

// Saved ONCE to S3 so Step Functions stays under its 256 KB limit
export interface SolverProblem {
  weddingId: string;
  jobId: string;
  extremeGrudgeRadiusM: number;
  tables: Array<{
    idx: number;
    id: string;
    capacity: number;
    tags: string[];
    distFood: number;
    distStage: number;
    distDj: number;
    distExit: number;
    pinned: boolean;
  }>;
  tableDistMatrix: number[][]; // Pre-calculated distance between every pair of tables
  blocks: SuperNode[];
  edges: CompactEdge[];
}

export interface WorkerConfig {
  workerId: string;
  seed: number;
  weightProfile: WeightProfile;
  timeBudgetMs: number;
}

export interface ScoreBreakdown {
  totalScore: number;            // Lower is better
  hardGrudgeViolations: number;
  extremeGrudgeViolations: number;
  softGrudgeViolations: number;
  accessibilityViolations: number;
  elderlyAvgFoodDistM: number;
  elderlyMinDjDistM: number;
  friendPairsTogether: number;
  familyClusterScore: number;
  lonelyTablesCount: number;
  minEnemyDistM: number;
}

export interface SolverResult {
  workerId: string;
  engine: "rust-sa" | "python-cpsat";
  weightProfile: WeightProfile;
  iterations: number;
  elapsedMs: number;
  assignment: number[];          // assignment[blockIdx] = tableIdx
  breakdown: ScoreBreakdown;
  skipped?: boolean;
  error?: string;
}

export interface RankedPlan {
  rank: 1 | 2 | 3;
  title: string;
  tagline: string;
  solverEngine: string;
  weightProfile: WeightProfile;
  assignment: Record<string, string[]>; // tableId -> list of guestIds (for UI)
  blockAssignment: number[];
  breakdown: ScoreBreakdown;
  peaceProof: string[];
  aiSummary?: string;
}

export interface SolveRequest {
  weddingId: string;
  userId?: string;
  hall: HallLayout;
  guests: Guest[];
  relationships: Relationship[];
  pinnedTables?: Record<string, string[]>; // tableId -> locked guestIds
}

export interface SolveResponse {
  jobId: string;
  weddingId: string;
  warnings: string[];
  summaryStats: {
    totalGuests: number;
    totalBlocks: number;
    compressionRatio: number;
    totalTables: number;
    totalEdges: number;
    validateMs: number;
    totalIterations: number;
    workersSucceeded: number;
  };
  topPlans: RankedPlan[];
}

export interface WeddingRecord {
  weddingId: string;
  title: string;
  ownerId: string;
  hall: HallLayout;
  guests: Guest[];
  relationships: Relationship[];
  updatedAt: string;
  latestPlans?: RankedPlan[];
}

export interface ParsedNotesResponse {
  relationships: Array<{
    aName: string;
    bName: string;
    type: Exclude<RelationshipType, "MUST_NEIGHBOR">;
    note?: string;
  }>;
  needs: Array<{
    guestName: string;
    addNeeds: string[];
  }>;
}