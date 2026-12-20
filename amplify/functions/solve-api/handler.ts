import { SFNClient, StartSyncExecutionCommand } from "@aws-sdk/client-sfn";

const sfn = new SFNClient({});
const STATE_MACHINE_ARN = process.env.STATE_MACHINE_ARN!;

export const handler = async (event: {
  body?: string;
  requestContext?: { authorizer?: { jwt?: { claims?: { sub?: string } } } };
}) => {
  try {
    const payload = JSON.parse(event.body ?? "{}");
    if (!payload.hall || !payload.guests || !payload.weddingId) {
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "weddingId, hall, and guests are required." }),
      };
    }

    const userId = event.requestContext?.authorizer?.jwt?.claims?.sub ?? "demo-host";
    const result = await sfn.send(
      new StartSyncExecutionCommand({
        stateMachineArn: STATE_MACHINE_ARN,
        input: JSON.stringify({ ...payload, userId }),
      })
    );

    if (result.status !== "SUCCEEDED" || !result.output) {
      return {
        statusCode: 422,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: result.cause ?? result.error ?? "Seating workflow failed" }),
      };
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: result.output,
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err instanceof Error ? err.message : "Server error" }),
    };
  }
};