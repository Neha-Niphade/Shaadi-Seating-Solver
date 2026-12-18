import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, GetCommand, QueryCommand, DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "node:crypto";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE_NAME = process.env.DATA_TABLE_NAME!;

const json = (statusCode: number, data: unknown) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});

export const handler = async (event: {
  requestContext?: { http?: { method?: string }; authorizer?: { jwt?: { claims?: { sub?: string } } } };
  pathParameters?: { weddingId?: string };
  body?: string;
}) => {
  const method = event.requestContext?.http?.method ?? "GET";
  const ownerId = event.requestContext?.authorizer?.jwt?.claims?.sub ?? "demo-host";
  const weddingId = event.pathParameters?.weddingId;

  try {
    // GET /weddings — list current user's weddings
    if (method === "GET" && !weddingId) {
      const resp = await ddb.send(new QueryCommand({
        TableName: TABLE_NAME,
        IndexName: "ByOwner",
        KeyConditionExpression: "GSI1PK = :owner",
        ExpressionAttributeValues: { ":owner": `USER#${ownerId}` },
        ScanIndexForward: false,
      }));
      return json(200, { weddings: resp.Items ?? [] });
    }

    // POST /weddings — save or update a wedding
    if (method === "POST") {
      const body = JSON.parse(event.body ?? "{}");
      if (!body.hall || !body.guests) return json(400, { error: "hall and guests are required." });
      const id = body.weddingId ?? randomUUID();
      const updatedAt = new Date().toISOString();
      const item = {
        PK: `WEDDING#${id}`, SK: "META",
        GSI1PK: `USER#${ownerId}`, GSI1SK: updatedAt,
        weddingId: id, ownerId,
        title: body.title ?? `Wedding (${body.guests.length} guests)`,
        hall: body.hall, guests: body.guests, relationships: body.relationships ?? [], updatedAt,
      };
      await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: item }));
      return json(200, item);
    }

    // GET /weddings/{weddingId} — load wedding + latest Top 3 plans
    if (method === "GET" && weddingId) {
      const [meta, plan] = await Promise.all([
        ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `WEDDING#${weddingId}`, SK: "META" } })),
        ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `WEDDING#${weddingId}`, SK: "LATEST_PLAN" } })),
      ]);
      if (!meta.Item) return json(404, { error: "Wedding not found" });
      if (meta.Item.ownerId !== ownerId) return json(403, { error: "Forbidden" });
      return json(200, { ...meta.Item, latestPlans: plan.Item?.topPlans ?? [] });
    }

    // DELETE /weddings/{weddingId}
    if (method === "DELETE" && weddingId) {
      const existing = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: { PK: `WEDDING#${weddingId}`, SK: "META" } }));
      if (!existing.Item) return json(404, { error: "Wedding not found" });
      if (existing.Item.ownerId !== ownerId) return json(403, { error: "Forbidden" });
      await ddb.send(new DeleteCommand({ TableName: TABLE_NAME, Key: { PK: `WEDDING#${weddingId}`, SK: "META" } }));
      return json(200, { deleted: true, weddingId });
    }

    return json(405, { error: `Unsupported route: ${method}` });
  } catch (err) {
    return json(500, { error: err instanceof Error ? err.message : "DynamoDB CRUD error" });
  }
};