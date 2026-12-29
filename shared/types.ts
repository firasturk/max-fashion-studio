import type { Config } from "./config";

export type TaskStatus = "queued" | "processing" | "ready" | "review" | "approved" | "failed";
export type BatchState = "idle" | "running" | "paused";

export interface User {
  id: string;
  email: string;
  name: string;
  role: "admin" | "member";
  /** Two-step verification is on for this account. */
  twoStep?: boolean;
  /** The workspace requires two-step verification and this account has not set it up yet. */
  mustSetup?: boolean;
}

export interface Preset {
  id: string;
  name: string;
  config: string;
  created: number;
}

export interface Batch {
  id: string;
  name: string;
  config: string; // JSON of Config
  state: BatchState;
  last_error?: string | null;
  created: number;
  updated: number;
  /** Present on the batches list only. */
  spent?: number;
  total?: number;
  completed?: number;
  review?: number;
  approved?: number;
  failed?: number;
  queued?: number;
  /** Up to three latest result task ids, for previews on the batches page. */
  thumbs?: string[];
}

export interface EngineModel {
  slug: string;
  name: string;
  enabled: boolean;
  reason: string;
}

export interface Source {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** part: another photo of the outfit a lead photo stands for (AI Baby). */
  role: "lead" | "part" | "supporting";
  created: number;
  /** AI Baby pack or set: the baby this photo belongs to; null when the product has one baby. */
  baby?: number | null;
  /** AI Baby: boy or girl chosen for this product; null follows the batch. */
  gender?: "auto" | "boy" | "girl" | null;
  /** JSON RefPicks: the reference photo chosen for each image of the product. */
  ref_picks?: string | null;
  /** Footwear: JSON FootPicks, the references matched to this shoe. */
  picks?: string | null;
  /** Skill this photo runs with inside a Zaid creative direction batch; null = the batch's skill. */
  skill?: string | null;
}

export interface QA {
  found: boolean;
  count: number;
  box: number[];
  productConcern: boolean;
  /** false when the studio card does not show the same face as card 1 */
  sameFace?: boolean;
  notes: string;
  /** Footwear: what differs from the product photos, one short phrase each. */
  differences?: string[];
  offset?: number;
  centered?: boolean;
  automated: boolean;
}

export interface Task {
  id: string;
  source: string;
  card: number;
  status: TaskStatus;
  output: string | null;
  qa: string | null;
  error: string | null;
  prompt: string;
  attempts: number;
  request_id: string | null;
  /** JSON EditorialBrief for editorial-mode tasks. */
  brief: string | null;
  /** Estimated spend so far on this task (all attempts). */
  cost: number;
  updated: number;
}

/** A prompt the team liked, saved under a skill to reuse as the direction of later batches. */
export interface LookInfo {
  id: string;
  skill: string;
  name: string;
  scene: string;
  pose: string;
  light: string;
  /** true when a reminder image (the result it was saved from) is stored with it. */
  image: boolean;
  created: number;
}

/** A skill as the team sees and edits it. */
/** The Mood board entry of Creative direction: a built-in the team can rename, hide and star. */
export interface MoodBoardInfo {
  title: string;
  caption: string;
  description: string;
  hidden: boolean;
  favourite: boolean;
}

export interface SkillInfo {
  id: string;
  title: string;
  caption: string;
  description: string;
  goal: string;
  library: string;
  builtIn: boolean;
  edited: boolean;
  /** Text is written from the reference photos and refreshed when they change. */
  auto: boolean;
  /** Starred by the current user. */
  favourite: boolean;
  /** Reference-library photo shown on the card, if the skill has any. */
  thumb?: string;
}

/** Team overrides for a production approach card. */
export interface ModeOverride {
  title?: string;
  caption?: string;
  hidden?: boolean;
}

export interface StateResponse {
  user: User;
  batches: Batch[];
  spendThreshold: number;
  zaidDirection: string;
  /** Creative direction's Mood board entry (name, tagline, hidden, starred). */
  moodBoard?: MoodBoardInfo;
  /** Renamed or hidden production approaches, keyed by mode id. */
  modes: Record<string, ModeOverride>;
  /** Version stamp of the uploaded hero video, empty when none. */
  hero: string;
  engine: {
    model: string;
    configured: boolean;
    source: "secret" | "stored" | "none";
    openai: "secret" | "stored" | "none";
    /** Claude key for the in-app assistant. */
    anthropic?: "secret" | "stored" | "none";
    /** GitHub is connected: the chat can change the studio itself through the developer agent. */
    github?: boolean;
    /** The developer agent is set up and checking in: the chat can change the studio itself. */
    developer?: boolean;
    google: "secret" | "stored" | "none";
    fal: "secret" | "stored" | "none";
    review: boolean;
    /** Google Cloud (Vertex AI) service account, when one is saved; it takes over every Google call. */
    vertex?: { project: string; location: string } | null;
  };
}

export interface BatchResponse {
  batch: Batch;
  sources: Source[];
  tasks: Task[];
}

export interface BatchSummary {
  total: number;
  completed: number;
  queued: number;
  processing: number;
  review: number;
  ready: number;
  failed: number;
}

export type { Config };

/** One recorded click, decision or engine outcome (Admin: Activity). */
export interface StudioEvent {
  id: string;
  at: number;
  user: string | null;
  actor: "user" | "engine" | "learn";
  kind: string;
  batch: string | null;
  task: string | null;
  source: string | null;
  skill: string | null;
  mode: string | null;
  data: string;
}

/** One lesson in the brand memory (Admin: Brand memory). */
export interface MemoryItem {
  id: string;
  scope: string;
  kind: "rule" | "avoid" | "insight";
  title: string;
  text: string;
  evidence: number;
  examples: string;
  status: "suggested" | "active" | "dismissed";
  created: number;
  updated: number;
}

/** One message in the in-app assistant chat. */
export interface AssistantTurn {
  role: "user" | "assistant";
  text: string;
  /** What the assistant did for this reply (tool calls), shown under the message. */
  actions?: { tool: string; summary: string; job?: string }[];
  /** How many pictures the user attached (the pictures themselves are not persisted). */
  attachments?: number;
  at: number;
}

/** A change to the studio itself, carried out by the developer agent. */
export interface DevJobInfo {
  id: string;
  user: string;
  status: "queued" | "running" | "done" | "failed";
  request: string;
  result: string | null;
  run_url: string | null;
  created: number;
  updated: number;
}
