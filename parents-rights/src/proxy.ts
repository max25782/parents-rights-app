import { NextResponse, type NextRequest } from "next/server";

import { isLang, LANG_COOKIE, langFromAccept } from "@/i18n/lang";

export function proxy(request: NextRequest) {
  const current = request.cookies.get(LANG_COOKIE)?.value;
  if (isLang(current)) return NextResponse.next();
  const response = NextResponse.next();
  response.cookies.set(LANG_COOKIE, langFromAccept(request.headers.get("accept-language")), {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
