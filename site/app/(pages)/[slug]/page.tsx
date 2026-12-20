import { notFound } from "next/navigation";
import { CampaignPage } from "@/components/ds/campaign-page";
import { TrackPage } from "@/components/ds/track-page";
import { campaignById, campaigns, featured, featuredReason, latest, ranked, runsOfTrack, trackIds, trackName, trackNameInline } from "@/lib/campaigns";
import { daySpan } from "@/lib/format";
import { pageMetadata } from "@/lib/site";
import { trackInfo } from "@/lib/tracks";

/** One page per track and one per campaign, both named by what src/data/campaigns holds. */

export const dynamicParams = false;
export const generateStaticParams = () => [...trackIds, ...campaigns.map((c) => c.id)].map((slug) => ({ slug }));

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const campaign = campaignById(slug);
  if (campaign) {
    return pageMetadata({
      path: `/${slug}`,
      title: `Campaign ${campaign.name}: ${campaign.tracks.length} tracks, ${daySpan(campaign.from, campaign.to)}`,
      description: `Every row of campaign ${campaign.name}, run by ${campaign.ranBy.name}: scores, 95% intervals where the report gives them, cost and time for ${campaign.tracks.map((t) => trackNameInline(t.id)).join(", ")}.${featured !== latest && campaign === latest ? " The newest campaign." : ""}${featured !== latest && campaign === featured && featuredReason ? ` ${featuredReason}` : ""}`,
      image: campaign.id === latest.id ? "campaign" : "home",
    });
  }
  const run = runsOfTrack(slug)[0];
  return pageMetadata({
    path: `/${slug}`,
    title: `${trackName(slug)} benchmark: ${run ? ranked(run.track).length : 0} web data APIs ranked`,
    description: `${trackInfo(slug).does} ${run ? `${run.track.tasks} tasks in campaign ${run.campaign.name}. ` : ""}Scores, cost and time for each provider, with the task and key that produced them.`,
    image: slug,
  });
}

export default async function Page({ params }: Props) {
  const { slug } = await params;
  const campaign = campaignById(slug);
  if (campaign) return <CampaignPage campaign={campaign} />;
  if (trackIds.includes(slug)) return <TrackPage id={slug} />;
  notFound();
}
