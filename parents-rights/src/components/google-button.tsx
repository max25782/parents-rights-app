"use client";

import { useT } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { startGoogleLogin } from "@/lib/auth-api";
import { cn } from "@/lib/utils";

export function GoogleButton({ className }: { className?: string }) {
  const t = useT();
  return (
    <Button type="button" variant="outline" size="lg" className={cn("w-full", className)} onClick={startGoogleLogin}>
      {t.continueGoogle}
    </Button>
  );
}
