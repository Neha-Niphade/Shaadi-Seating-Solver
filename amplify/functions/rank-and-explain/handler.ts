import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import type { RankedPlan, SolverProblem, SolverResult } from "../shared/types.js";

const s3 = new S3Client({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: {
    removeUndefinedValues: true,
  },
});
const eb = new EventBridgeClient({});
const bedrock = new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION ?? "ap-south-1" });

const TABLE_NAME = process.env.DATA_TABLE_NAME!;
const EVENT_BUS = process.env.EVENT_BUS_NAME ?? "default";
const MODEL_ID = "amazon.nova-micro-v1:0";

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

// Converts compact block assignments back into { tableId: guestIds[] } for the React UI
function hydrateTableMap(prob: SolverProblem, assignment: number[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of prob.tables) out[t.id] = [];
  assignment.forEach((tableIdx, blockIdx) => {
    out[prob.tables[tableIdx].id].push(...prob.blocks[blockIdx].memberIds);
  });
  return out;
}

// Builds clear Peace Proof bullet points shown on the dashboard
function buildPeaceProof(prob: SolverProblem, res: SolverResult): string[] {
  const proofs: string[] = [];
  const { breakdown, assignment } = res;

  for (const g of prob.edges.filter((e) => e.type === "EXTREME_GRUDGE" || e.type === "HARD_GRUDGE").slice(0, 2)) {
    const t1 = assignment[g.a];
    const t2 = assignment[g.b];
    const distM = t1 === t2 ? 0 : prob.tableDistMatrix[t1][t2];
    const nameA = prob.blocks[g.a].memberNames[0];
    const nameB = prob.blocks[g.b].memberNames[0];
    proofs.push(
      distM === 0
        ? `Warning: ${nameA} and ${nameB} share ${prob.tables[t1].id} (tight constraint clash).`
        : `${nameA} (${prob.tables[t1].id}) and ${nameB} (${prob.tables[t2].id}) are ${distM.toFixed(1)}m apart.`
    );
  }

  if (prob.blocks.some((b) => b.hasElderly)) {
    proofs.push(
      `Elderly groups average ${breakdown.elderlyAvgFoodDistM.toFixed(1)}m from Food and at least ${breakdown.elderlyMinDjDistM.toFixed(1)}m from the DJ.`
    );
  }
  proofs.push(`${prob.blocks.length}/${prob.blocks.length} Fevicol blocks stayed intact; ${breakdown.friendPairsTogether} friend pairs share a table.`);
  return proofs;
}

// Optional Bedrock summary (skipped gracefully if slower than 900ms)
async function generateBedrockTagline(title: string, proof: string[]): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const resp = await bedrock.send(
      new ConverseCommand({
        modelId: MODEL_ID,
        messages: [{ role: "user", content: [{ text: `Write one upbeat 18-word wedding summary for "${title}" using: ${proof.join(" ")} No emojis.` }] }],
        inferenceConfig: { maxTokens: 60, temperature: 0.3 },
      }),
      { abortSignal: controller.signal }
    );
    return resp.output?.message?.content?.[0]?.text?.trim();
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export const handler = async (event: RankInput) => {
  const { validation, solverBranches } = event;
  const [rustResults, cpsatResult] = solverBranches;

  const all = [...(rustResults ?? []), cpsatResult].filter(
    (r): r is SolverResult => !!r && !r.skipped && r.assignment?.length > 0
  );
  if (all.length === 0) throw new Error("All parallel solvers failed or returned infeasible plans.");

  const obj = await s3.send(
    new GetObjectCommand({ Bucket: validation.problemRef.bucket, Key: validation.problemRef.key })
  );
  const prob: SolverProblem = JSON.parse(await obj.Body!.transformToString("utf-8"));

  // Pick 3 distinct winners
  const zeroDrama = [...all].sort((a, b) => {
    const va = a.breakdown.hardGrudgeViolations * 100 + a.breakdown.extremeGrudgeViolations * 10;
    const vb = b.breakdown.hardGrudgeViolations * 100 + b.breakdown.extremeGrudgeViolations * 10;
    return va !== vb ? va - vb : b.breakdown.minEnemyDistM - a.breakdown.minEnemyDistM;
  })[0];

  const familyBest = [...all].sort((a, b) => {
    const penA = a.workerId === zeroDrama.workerId ? -5 : 0;
    const penB = b.workerId === zeroDrama.workerId ? -5 : 0;
    return b.breakdown.familyClusterScore + b.breakdown.friendPairsTogether * 2 + penB
      - (a.breakdown.familyClusterScore + a.breakdown.friendPairsTogether * 2 + penA);
  })[0];

  const eldersBest = [...all].sort((a, b) => {
    const penA = a.workerId === zeroDrama.workerId || a.workerId === familyBest.workerId ? 2 : 0;
    const penB = b.workerId === zeroDrama.workerId || b.workerId === familyBest.workerId ? 2 : 0;
    return a.breakdown.elderlyAvgFoodDistM + penA - (b.breakdown.elderlyAvgFoodDistM + penB);
  })[0];

  const picks = [
    { title: "Zero Drama Champion", res: zeroDrama },
    { title: "Best Family Clusters", res: familyBest },
    { title: "Best Grandparents-Near-Food", res: eldersBest },
  ];

  const topPlans: RankedPlan[] = await Promise.all(
    picks.map(async (pick, i) => {
      const peaceProof = buildPeaceProof(prob, pick.res);
      const aiSummary = i === 0 ? await generateBedrockTagline(pick.title, peaceProof) : undefined;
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
        aiSummary,
      };
    })
  );

  const totalIterations = all.reduce((s, r) => s + (r.iterations ?? 0), 0);
  const now = new Date().toISOString();

  // Save plan history + latest snapshot to DynamoDB
  await Promise.all([
    ddb.send(new PutCommand({
      TableName: TABLE_NAME,
      Item: { PK: `WEDDING#${validation.weddingId}`, SK: `PLAN#${validation.jobId}`, createdAt: now, warnings: validation.warnings, summaryStats: validation.summaryStats, totalIterations, workerCount: all.length, topPlans },
    })),
    ddb.send(new PutCommand({
      TableName: TABLE_NAME,
      Item: { PK: `WEDDING#${validation.weddingId}`, SK: "LATEST_PLAN", jobId: validation.jobId, updatedAt: now, topPlans },
    })),
  ]);

  // Fire async event to EventBridge -> SNS planner email alert
  await eb.send(new PutEventsCommand({
    Entries: [{
      EventBusName: EVENT_BUS,
      Source: "shaadi.solver",
      DetailType: "SeatingPlanGenerated",
      Detail: JSON.stringify({
        weddingId: validation.weddingId,
        jobId: validation.jobId,
        totalIterations,
        championHardViolations: topPlans[0].breakdown.hardGrudgeViolations,
        championHeadline: topPlans[0].aiSummary ?? topPlans[0].tagline,
      }),
    }],
  }));

  return {
    jobId: validation.jobId,
    weddingId: validation.weddingId,
    warnings: validation.warnings,
    summaryStats: { ...validation.summaryStats, totalIterations, workersSucceeded: all.length },
    topPlans,
  };
};