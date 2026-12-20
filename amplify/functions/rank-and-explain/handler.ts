import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import type { RankedPlan, SolverProblem, SolverResult } from "../shared/types.js";

const s3 = new S3Client({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: {
    removeUndefinedValues: true,
  },
});
const eb = new EventBridgeClient({});

const TABLE_NAME = process.env.DATA_TABLE_NAME!;
const EVENT_BUS = process.env.EVENT_BUS_NAME ?? "default";

interface RankInput {
  validation: {
    weddingId: string;
    jobId: string;
    problemRef: { bucket: string; key: string };
    warnings: string[];
    summaryStats: Record<string, number>;
  };
  solverBranches: [SolverResult[], SolverResult];
}

// Converts compact [blockIdx -> tableIdx] into { tableId: guestId[] } for the UI.
function hydrateTableMap(
  prob: SolverProblem,
  assignment: number[]
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of prob.tables) out[t.id] = [];
  assignment.forEach((tableIdx, blockIdx) => {
    const tId = prob.tables[tableIdx].id;
    out[tId].push(...prob.blocks[blockIdx].memberIds);
  });
  return out;
}

// Pure deterministic "Peace Proof" highlights shown beside each Champion plan.
function buildPeaceProof(prob: SolverProblem, res: SolverResult): string[] {
  const proofs: string[] = [];
  const { breakdown, assignment } = res;

  const grudges = prob.edges
    .filter((e) => e.type === "EXTREME_GRUDGE" || e.type === "HARD_GRUDGE")
    .slice(0, 2);

  for (const g of grudges) {
    const t1 = assignment[g.a];
    const t2 = assignment[g.b];
    const distM = t1 === t2 ? 0 : prob.tableDistMatrix[t1][t2];
    const nameA = prob.blocks[g.a].memberNames[0];
    const nameB = prob.blocks[g.b].memberNames[0];
    if (distM === 0) {
      proofs.push(
        `Warning: ${nameA} and ${nameB} share ${prob.tables[t1].id} (tight constraint clash).`
      );
    } else {
      proofs.push(
        `${nameA} (${prob.tables[t1].id}) and ${nameB} (${prob.tables[t2].id}) are ${distM.toFixed(1)}m apart.`
      );
    }
  }

  const elderlyCount = prob.blocks.filter((b) => b.hasElderly).length;
  if (elderlyCount > 0) {
    proofs.push(
      `Elderly groups average ${breakdown.elderlyAvgFoodDistM.toFixed(1)}m from the Food Buffet and sit at least ${breakdown.elderlyMinDjDistM.toFixed(1)}m from the DJ.`
    );
  }

  proofs.push(
    `${prob.blocks.length}/${prob.blocks.length} Fevicol blocks stayed intact; ${breakdown.friendPairsTogether} friend pairs share a table.`
  );
  return proofs;
}

export const handler = async (event: RankInput) => {
  const { validation, solverBranches } = event;
  const [rustResults, cpsatResult] = solverBranches;

  const allCandidates = [...(rustResults ?? []), cpsatResult].filter(
    (r): r is SolverResult => !!r && !r.skipped && r.assignment?.length > 0
  );
  if (allCandidates.length === 0) {
    throw new Error("All parallel solvers failed or returned infeasible plans.");
  }

  const obj = await s3.send(
    new GetObjectCommand({
      Bucket: validation.problemRef.bucket,
      Key: validation.problemRef.key,
    })
  );
  const prob: SolverProblem = JSON.parse(await obj.Body!.transformToString("utf-8"));

  // Champion 1: Zero Drama (lowest hard+extreme violations, widest enemy distance)
  const zeroDrama = [...allCandidates].sort((a, b) => {
    const va = a.breakdown.hardGrudgeViolations * 100 + a.breakdown.extremeGrudgeViolations * 10;
    const vb = b.breakdown.hardGrudgeViolations * 100 + b.breakdown.extremeGrudgeViolations * 10;
    if (va !== vb) return va - vb;
    return b.breakdown.minEnemyDistM - a.breakdown.minEnemyDistM;
  })[0];

  // Champion 2: Best Family Clusters (prefers a distinct worker when available)
  const familyBest = [...allCandidates].sort((a, b) => {
    const dupA = a.workerId === zeroDrama.workerId ? -5 : 0;
    const dupB = b.workerId === zeroDrama.workerId ? -5 : 0;
    return (
      b.breakdown.familyClusterScore + b.breakdown.friendPairsTogether * 2 + dupB -
      (a.breakdown.familyClusterScore + a.breakdown.friendPairsTogether * 2 + dupA)
    );
  })[0];

  // Champion 3: Best Grandparents-Near-Food
  const eldersBest = [...allCandidates].sort((a, b) => {
    const dupA = a.workerId === zeroDrama.workerId || a.workerId === familyBest.workerId ? 2 : 0;
    const dupB = b.workerId === zeroDrama.workerId || b.workerId === familyBest.workerId ? 2 : 0;
    return a.breakdown.elderlyAvgFoodDistM + dupA - (b.breakdown.elderlyAvgFoodDistM + dupB);
  })[0];

  const picks: Array<{ title: string; res: SolverResult }> = [
    { title: "Zero Drama Champion", res: zeroDrama },
    { title: "Best Family Clusters", res: familyBest },
    { title: "Best Grandparents-Near-Food", res: eldersBest },
  ];

  const topPlans: RankedPlan[] = picks.map((pick, i) => {
    const peaceProof = buildPeaceProof(prob, pick.res);
    return {
      rank: (i + 1) as 1 | 2 | 3,
      title: pick.title,
      tagline: peaceProof[0] ?? "Optimized wedding hall layout.",
      solverEngine: `${pick.res.engine} (${pick.res.workerId})`,
      weightProfile: pick.res.weightProfile,
      assignment: hydrateTableMap(prob, pick.res.assignment),
      blockAssignment: pick.res.assignment,
      breakdown: pick.res.breakdown,
      peaceProof,
    };
  });

  const totalIterations = allCandidates.reduce((s, r) => s + (r.iterations ?? 0), 0);
  const now = new Date().toISOString();

  await Promise.all([
    ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `WEDDING#${validation.weddingId}`,
          SK: `PLAN#${validation.jobId}`,
          createdAt: now,
          warnings: validation.warnings,
          summaryStats: validation.summaryStats,
          totalIterations,
          workerCount: allCandidates.length,
          topPlans,
        },
      })
    ),
    ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `WEDDING#${validation.weddingId}`,
          SK: "LATEST_PLAN",
          jobId: validation.jobId,
          updatedAt: now,
          topPlans,
        },
      })
    ),
  ]);

  await eb.send(
    new PutEventsCommand({
      Entries: [
        {
          EventBusName: EVENT_BUS,
          Source: "shaadi.solver",
          DetailType: "SeatingPlanGenerated",
          Detail: JSON.stringify({
            weddingId: validation.weddingId,
            jobId: validation.jobId,
            totalIterations,
            championHardViolations: topPlans[0].breakdown.hardGrudgeViolations,
            championHeadline: topPlans[0].tagline,
          }),
        },
      ],
    })
  );

  return {
    jobId: validation.jobId,
    weddingId: validation.weddingId,
    warnings: validation.warnings,
    summaryStats: {
      ...validation.summaryStats,
      totalIterations,
      workersSucceeded: allCandidates.length,
    },
    topPlans,
  };
};