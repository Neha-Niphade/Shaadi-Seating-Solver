import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

const bedrock = new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION ?? "ap-south-1" });

export const handler = async (event: { body?: string }) => {
  try {
    const { notes, guestNames = [] } = JSON.parse(event.body ?? "{}");
    if (!notes || typeof notes !== "string") {
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "Missing notes text" }),
      };
    }

    const prompt = [
      "You extract wedding seating rules as STRICT JSON only (no markdown fences).",
      `Known guest names: ${guestNames.slice(0, 150).join(", ")}`,
      "Match names to the closest known guest names when possible.",
      "Output schema:",
      '{"relationships":[{"aName":"...","bName":"...","type":"HARD_GRUDGE|EXTREME_GRUDGE|SOFT_GRUDGE|BEST_FRIENDS","note":"..."}],"needs":[{"guestName":"...","addNeeds":["near_food"|"quiet"|"easy_exit"]}]}',
      `User notes: """${notes}"""`,
    ].join("\n");

    const resp = await bedrock.send(
      new ConverseCommand({
        modelId: "amazon.nova-micro-v1:0",
        messages: [{ role: "user", content: [{ text: prompt }] }],
        inferenceConfig: { maxTokens: 450, temperature: 0.0 },
      })
    );

    const raw = resp.output?.message?.content?.[0]?.text ?? "{}";
    const parsed = JSON.parse(raw.replace(/```json|```/g, "").trim());
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err instanceof Error ? err.message : "AI parse failed" }),
    };
  }
};