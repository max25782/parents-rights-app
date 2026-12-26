import { BottomNav } from "@/components/bottom-nav";

/** Заглушка для экранов, которые ещё не нарисованы. */
export function ComingSoon({
  title,
  text,
}: {
  title: string;
  text: string;
}) {
  return (
    <>
      <main className="flex flex-1 flex-col gap-2 px-5 pt-8">
        <h1 className="text-[26px] leading-8 font-bold">{title}</h1>
        <p className="text-[15px] leading-[22px] text-muted-foreground">
          {text}
        </p>
      </main>
      <BottomNav />
    </>
  );
}
