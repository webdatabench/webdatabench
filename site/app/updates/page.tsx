import Link from "next/link";
import { day } from "@/lib/format";
import { pageMetadata } from "@/lib/site";
import { updates } from "@/lib/updates";

export const metadata = pageMetadata({
  path: "/updates",
  title: "Changelog",
  description: "Every campaign, later run and change to Web Data Bench, newest first, with the date and a link to the rows.",
});

export default function Updates() {
  return (
    <>
      <div className="page-head">
        <h1>Changelog</h1>
        <p className="lede">Campaigns, runs added later and changes to the project, newest first.</p>
      </div>
      <ol className="log">
        {updates.map((u) => (
          <li key={`${u.date}${u.title}`}>
            <time dateTime={u.date}>{day(u.date)}</time>
            <div>
              <h2>
                <Link href={u.href}>{u.title}</Link>
              </h2>
              <p>{u.text}</p>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}
