import { z } from "zod";
import raw from "@/data/updates.json";
import { campaigns, providerName, separateByProvider, separateText, sentence, trackNameInline } from "@/lib/campaigns";
import { count, listText } from "@/lib/format";

/** The changelog: project notes from data/updates.json, plus an entry for every campaign, later run and separate run in the data. */

export type Update = { date: string; title: string; text: string; href: string };

const notes = z.array(z.object({ date: z.string(), title: z.string(), text: z.string(), href: z.string() })).parse(raw);

const fromData: Update[] = campaigns.flatMap((c) => {
  const tasks = c.tracks.map((t) => `${trackNameInline(t.id)} (${t.tasks})`);
  const finished = c.tracks.map((t) => t.date).sort().at(-1) ?? c.to;
  const later = c.tracks.flatMap((t) =>
    t.rows.flatMap((r): Update[] => (r.laterRun ? [{ date: r.laterRun.date, title: `${providerName(r.provider)} measured later on ${trackNameInline(t.id)}, campaign ${c.name}`, text: r.laterRun.note, href: `/${t.id}` }] : [])),
  );
  // One entry for each day a provider ran separately. Two runs of one track on one day are two entries.
  const apart = c.tracks.flatMap((track) =>
    separateByProvider(track).flatMap(({ newest, earlier }) => {
      const oldestFirst = [newest, ...earlier].reverse();
      return oldestFirst.map((row, nth) => ({ track, row, nth, thatDay: oldestFirst.slice(0, nth).filter((r) => r.separateRun.date === row.separateRun.date).length }));
    }),
  );
  const runs = [...Map.groupBy(apart, ({ row, thatDay }) => `${row.provider} ${row.separateRun.date} ${thatDay}`).values()].flatMap((rows): Update[] => {
    const [first] = rows;
    if (!first) return [];
    const name = providerName(first.row.provider);
    const changed = [...new Set(rows.flatMap((x) => (x.row.separateRun.changed ? [x.row.separateRun.changed] : [])))];
    return [{ date: first.row.separateRun.date, title: `${name} run separately${rows.some((x) => x.nth) ? " again" : ""} on ${count(rows.length, "track")}, beside campaign ${c.name}`, text: `Tracks: ${listText(rows.map((x) => trackNameInline(x.track.id)))}. ${[separateText(rows).shared, ...changed.map(sentence)].join(" ")}`, href: `/${c.id}` }];
  });
  return [{ date: finished, title: `Campaign ${c.name} finished`, text: `Run by ${c.ranBy.name}. Tracks, with the number of tasks scored: ${listText(tasks)}.`, href: `/${c.id}` }, ...later, ...runs.reverse()];
});

/** Newest first. */
export const updates: readonly Update[] = [...notes, ...fromData].sort((a, b) => b.date.localeCompare(a.date));
