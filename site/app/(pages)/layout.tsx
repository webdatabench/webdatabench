import type { ReactNode } from "react";
import { Footer } from "@/components/ds/shell";

/** Every page but the home: the page scrolls and ends on the full footer. The home is one screen with a one-line footer. */
export default function PagesLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <main id="main">{children}</main>
      <Footer />
    </>
  );
}
