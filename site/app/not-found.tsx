import Link from "next/link";

export default function NotFound() {
  return (
    <div className="page-head">
      <h1>There is no page at this address</h1>
      <p className="lede">
        Older head-to-head pages and posts were removed when the site was rebuilt. The <Link href="/">results</Link> and the <Link href="/providers">provider pages</Link> hold the same numbers.
      </p>
    </div>
  );
}
