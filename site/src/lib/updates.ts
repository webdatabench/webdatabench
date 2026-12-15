import { z } from "zod";
import raw from "@/data/updates.json";
import { campaigns, providerName, trackNameInline } from "@/lib/campaigns";
import { listText } from "@/lib/format";

/** The changelog: project notes from data/updates.json, plus an entry for every campaign and later run in the data. */

export type Update = { date: string; title: string; text: string; href: string };

const notes = z.array(z.object({ date: z.string(), title: z.string(), text: z.string(), href: z.string() })).parse(raw);

const fromData: Update[] = campaigns.flatMap((c) => {
  const tasks = c.tracks.map((t) => `${trackNameInline(t.id)} (${t.tasks})`);
  const finished = c.tracks.map((t) => t.date).sort().at(-1) ?? c.to;
  const later = c.tracks.flatMap((t) =>
    t.rows.flatMap((r): Update[] => (r.laterRun ? [{ date: r.laterRun.date, title: `${providerName(r.provider)} measured later on ${trackNameInline(t.id)}, campaign ${c.name}`, text: r.laterRun.note, href: `/${t.id}` }] : [])),
  );
  return [{ date: finished, title: `Campaign ${c.name} finished`, text: `Run by ${c.ranBy.name}. Tracks, with the number of tasks scored: ${listText(tasks)}.`, href: `/${c.id}` }, ...later];
});

/** Newest first. */
export const updates: readonly Update[] = [...notes, ...fromData].sort((a, b) => b.date.localeCompare(a.date));
