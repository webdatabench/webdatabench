import { campaigns } from "@/lib/campaigns";

/** /data/<campaign>.json: the campaign exactly as the pages read it, add-on rows included. */

export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = () => campaigns.map((c) => ({ file: `${c.id}.json` }));

export async function GET(_: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const campaign = campaigns.find((c) => `${c.id}.json` === file);
  return campaign ? Response.json(campaign) : new Response("Not found", { status: 404 });
}
