import Link from "next/link";
import { JsonLd } from "@/components/ds/json-ld";
import { faqs } from "@/lib/faq";
import { pageMetadata } from "@/lib/site";

export const metadata = pageMetadata({
  path: "/faq",
  title: "Questions about the benchmark",
  description: "Who runs Web Data Bench, when a task counts as finished, what the intervals and cost figures mean, and how to fix a setting or dispute an answer key.",
});

export default function Faq() {
  return (
    <>
      <JsonLd data={{ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }} />
      <div className="page-head">
        <h1>Questions about the benchmark</h1>
      </div>
      <div className="questions section">
        {faqs.map((f) => (
          <div key={f.id} id={f.id}>
            <h2>{f.q}</h2>
            <p>{f.a}</p>
            {f.link ? <p>{f.link.href.startsWith("/") ? <Link href={f.link.href}>{f.link.text}</Link> : <a href={f.link.href}>{f.link.text}</a>}</p> : null}
          </div>
        ))}
      </div>
    </>
  );
}
