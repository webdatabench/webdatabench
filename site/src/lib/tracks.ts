import raw from "@/data/tracks.json";
import { z } from "zod";

/**
 * What each track asks, with one real task from a frozen set in this repository. Written by scripts/campaigns.mts
 * from the task files, so the id, the instruction and the key are the file's own words.
 */

const sample = z.object({
  taskId: z.string(),
  /** The instruction in short form, for the answer sheet. */
  question: z.string(),
  /** The instruction as the agent received it. */
  instruction: z.string(),
  input: z.string(),
  key: z.array(z.object({ name: z.string(), value: z.string() })),
  /** The key in one line. */
  keyText: z.string(),
  keySource: z.string(),
  set: z.string(),
  file: z.string(),
});

const infoSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["agent", "api"]),
  /** One sentence: what has to happen for a task to count. */
  does: z.string(),
  grading: z.string(),
  sample: sample.nullable(),
});

export type TrackInfo = z.infer<typeof infoSchema>;

const infos: readonly TrackInfo[] = z.array(infoSchema).parse(raw);

export const TRACK_IDS: readonly string[] = infos.map((t) => t.id);

/** A track a campaign file brings before it has an entry here still gets a page, named from its id. */
export const trackInfo = (id: string): TrackInfo =>
  infos.find((t) => t.id === id) ?? { id, name: id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, " "), kind: "agent", does: "Each provider runs the same frozen tasks.", grading: "A script checks every answer against its key.", sample: null };

/** The tracks with a task on the answer sheet, in order. */
export const sheetTracks: readonly (TrackInfo & { sample: NonNullable<TrackInfo["sample"]> })[] = infos.flatMap((t) => (t.sample ? [{ ...t, sample: t.sample }] : []));
