/**
 * Shared TypeScript contracts matching the "Fevicol Grouping", "Pakka Rules",
 * and "Khushi Score" schema across all Lambdas and the React frontend.
 */

export type AgeGroup = "elderly" | "adult" | "kid";
export type Side = "bride" | "groom" | "both";

export type RelationshipType =
  | "HARD_GRUDGE"      // Level 1: never share the same table (+100,000)
  | "EXTREME_GRUDGE"   // Level 2: not even neighboring tables <= 8m (+10,000)
  | "SOFT_GRUDGE"      // Mild awkwardness (+500)
  | "BEST_FRIENDS"     // Happy pairing (-30 * weight)
  | "MUST_NEIGHBOR";   // Synthetic link created when a joint family splits across tables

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
  tags: string[]; // e.g., ["near_food", "quiet", "ground", "near_dj", "young_vibe", "easy_exit"]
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
  age?: number;           // Entered manually; optional
  side: Side;
  familyGroup: string;
  needs: string[];        // e.g., ["near_food", "quiet", "wheelchair", "easy_exit"]
  coupleWith?: string | null;
  mustSitWith?: string | null;
  preferTogether?: boolean;
}

export interface Relationship {
  a: string;
  b: string;
  type: RelationshipType;
  weight?: number;        // Optional multiplier (default 1)
  note?: string;          // e.g., "Stopped speaking in 2009"
}

export interface SuperNode {
  id: string;
  idx: number;
  memberIds: string[];
  memberNames: string[];
  size: number;
  hasElderly: boolean;
  hasKid: boolean;
  kidAvgAge: number;      // -1 if no kids in block
  needs: string[];
  side: Side;
  familyGroup: string;
  familyIdx: number;
  dramaDegree: number;
  pinnedTableIdx: number; // -1 if unlocked, otherwise forced table index
}

export interface CompactEdge {
  a: number;
  b: number;
  type: RelationshipType;
  weight: number;
  note?: string;
}

export interface SolverProblem {
  weddingId: string;
  jobId: string;
  extremeGrudgeRadiusM: number; // Default 8.0m ("No Eye Contact" zone)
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
  tableDistMatrix: number[][];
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
  totalScore: number;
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
  assignment: number[];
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
  assignment: Record<string, string[]>; // tableId -> guestId[]
  blockAssignment: number[];
  breakdown: ScoreBreakdown;
  peaceProof: string[];
}

export interface SolveRequest {
  weddingId: string;
  userId?: string;
  hall: HallLayout;
  guests: Guest[];
  relationships: Relationship[];
  pinnedTables?: Record<string, string[]>;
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