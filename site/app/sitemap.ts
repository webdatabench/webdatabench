import type { MetadataRoute } from "next";
import { absoluteUrl, pages } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return pages().map((p) => ({ url: absoluteUrl(p.path), lastModified: p.date }));
}
