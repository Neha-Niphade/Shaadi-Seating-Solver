import { fetchAuthSession } from "aws-amplify/auth";
import type {
  ParsedNotesResponse,
  SolveRequest,
  SolveResponse,
  WeddingRecord,
} from "../../amplify/functions/shared/types";

// Read API URL exported by Amplify Gen 2 (`backend.addOutput({ custom: { seatingApiUrl } })`)
const outputsModules = import.meta.glob("../../amplify_outputs.json", { eager: true });
const outputsMod = outputsModules["../../amplify_outputs.json"] as
  | { default?: { custom?: { seatingApiUrl?: string } } }
  | undefined;

export const API_BASE_URL = outputsMod?.default?.custom?.seatingApiUrl?.replace(/\/$/, "") ?? "";

async function authHeaders(): Promise<Record<string, string>> {
  const session = await fetchAuthSession();
  const token = session.tokens?.idToken?.toString();
  if (!token) {
    throw new Error("Missing Cognito ID token. Please sign in again.");
  }
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!API_BASE_URL) {
    throw new Error("AWS backend not deployed yet. Run `npm run sandbox` first.");
  }
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

/** Calls POST /solve -> Synchronous Express Step Functions (8 Rust + 1 OR-Tools CP-SAT). */
export const runSolve = (payload: SolveRequest) =>
  request<SolveResponse>("/solve", { method: "POST", body: JSON.stringify(payload) });

/** Calls POST /ai/parse-notes -> Amazon Bedrock Nova Micro Hinglish extractor. */
export const parseWeddingNotes = (notes: string, guestNames: string[]) =>
  request<ParsedNotesResponse>("/ai/parse-notes", {
    method: "POST",
    body: JSON.stringify({ notes, guestNames }),
  });

/** DynamoDB Wedding CRUD wrappers. */
export const listWeddings = () => request<{ weddings: WeddingRecord[] }>("/weddings");

export const saveWedding = (wedding: Partial<WeddingRecord>) =>
  request<WeddingRecord>("/weddings", { method: "POST", body: JSON.stringify(wedding) });

export const loadWedding = (weddingId: string) =>
  request<WeddingRecord>(`/weddings/${encodeURIComponent(weddingId)}`);

export const deleteWedding = (weddingId: string) =>
  request<{ deleted: boolean }>(`/weddings/${encodeURIComponent(weddingId)}`, {
    method: "DELETE",
  });