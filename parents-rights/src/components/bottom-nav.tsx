"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FileText, House, ListChecks, MessageSquare } from "lucide-react";

import { useT } from "@/components/language-provider";
import { cn } from "@/lib/utils";

export function BottomNav() {
  const pathname = usePathname();
  const t = useT();
  const items = [
    { href: "/home", label: t.navHome, icon: House },
    { href: "/chat", label: t.navChat, icon: MessageSquare },
    { href: "/documents", label: t.navDocuments, icon: FileText },
    { href: "/rights", label: t.navRights, icon: ListChecks },
  ];

  return (
    <nav aria-label={t.navLabel} className="flex h-[72px] shrink-0 border-t bg-card">
      {items.map(({ href, label, icon: Icon }) => {
        const active = pathname === href;

        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium text-muted-foreground",
              active && "font-bold text-primary",
            )}
          >
            <Icon className="size-[22px]" aria-hidden />
            <span className="max-w-full truncate px-1">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
