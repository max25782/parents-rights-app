import { Suspense } from "react";

import { RightsFallback, RightsView } from "@/components/rights-view";

export default function RightsPage() {
  return (
    <Suspense fallback={<RightsFallback />}>
      <RightsView />
    </Suspense>
  );
}
