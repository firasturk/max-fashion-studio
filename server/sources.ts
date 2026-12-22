/** Adds one uploaded photo to a batch: the source row and the tasks its workflow needs. */
import type { Env } from "./env";
import { now, uuid } from "./db";
import { createsTasks, type BabyGender, type Config } from "@shared/config";
import { cardsForSource } from "@shared/baby";
import { buildPrompt } from "@shared/prompts";

export interface NewSource {
  id: string;
  batch: string;
  name: string;
  stem: string;
  key: string;
  referenceKey: string | null;
  mime: string;
  size: number;
  role: "lead" | "part" | "supporting";
  /** This photo's own skill; left out, it runs on the batch's skill. */
  skill?: string | null;
  /** AI Baby pack or set: the baby that wears this photo. */
  baby?: number | null;
  /** AI Baby pack: this baby wears the same item as an earlier one (1 = the second in it). */
  repeat?: number | null;
  /** AI Baby: boy or girl chosen for this product; null follows the batch. */
  gender?: BabyGender | null;
}

export async function insertSource(env: Env, config: Config, s: NewSource): Promise<void> {
  const statements = [
    env.DB.prepare(
      "INSERT INTO sources (id, batch, name, stem, key, reference_key, mime, size, role, skill, baby, repeat, gender, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      s.id,
      s.batch,
      s.name,
      s.stem,
      s.key,
      s.referenceKey,
      s.mime,
      s.size,
      s.role,
      s.skill ?? null,
      s.baby ?? null,
      s.repeat ?? null,
      s.gender ?? null,
      now(),
    ),
  ];
  if (createsTasks(config, s.role)) {
    for (let card = 1; card <= cardsForSource(config, s.baby); card++) {
      statements.push(
        env.DB.prepare(
          "INSERT INTO tasks (id, batch, source, card, status, prompt, updated) VALUES (?, ?, ?, ?, 'queued', ?, ?)",
        ).bind(uuid(), s.batch, s.id, card, s.skill ? "" : buildPrompt(config, card), now()),
      );
    }
  }
  await env.DB.batch(statements);
}
