// Prints what the site says from the campaign files under the current directory. test/addons.test.mts runs it on a copy.
import { absent, closedNote, latest, ranked, separate, separateNotes, trackIds } from "@/lib/campaigns";
import { faqs } from "@/lib/faq";
import { llmsText } from "@/lib/llms";
import { datasetLd, MAINTAINED_BY, pages } from "@/lib/site";
import { updates } from "@/lib/updates";

const tracks = latest.tracks.map((t) => ({
  id: t.id,
  ranked: ranked(t).map((r) => r.provider),
  separate: separate(t).map((r) => r.provider),
  notes: separateNotes(t),
  absent: absent(latest, t).map((a) => a.provider),
  closed: closedNote(latest, t),
}));
process.stdout.write(JSON.stringify({ campaign: latest, tracks, trackIds, llms: llmsText(), dataset: datasetLd(latest, latest.tracks, "/"), updates, faqs, footer: MAINTAINED_BY, pages: pages() }));
