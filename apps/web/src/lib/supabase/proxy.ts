import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { ANALYTICS_CONSENT_COOKIE } from "@/lib/analytics-consent";
import { supabaseEnv } from "@/lib/env";
import { CURRENT_PATH_HEADER, SESSION_EXPIRED_PATH, loginRedirectFor } from "@/lib/routes";
import { safeNextPath } from "@/lib/safe-next";

// Copies the (possibly cleared or refreshed) session cookies onto a redirect.
function redirectWithCookies(target: URL, response: NextResponse): NextResponse {
  const redirect = NextResponse.redirect(target);
  for (const cookie of response.cookies.getAll()) {
    redirect.cookies.set(cookie);
  }
  return redirect;
}

// Refreshes the session cookies on every request, sends a visitor without a session away from
// the protected pages, tells server code the current path, and signs a broken session out.
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  const { url, anonKey } = supabaseEnv();
  const { pathname, search } = request.nextUrl;

  // Server Components cannot read the path; failOnDbError needs it for `next`. Overwrites any
  // value the browser sent.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CURRENT_PATH_HEADER, `${pathname}${search}`);
  let response = NextResponse.next({ request: { headers: requestHeaders } });

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        // request.cookies.set updated the cookie header of request.headers; carry it over.
        const cookieHeader = request.headers.get("cookie");
        if (cookieHeader === null) {
          requestHeaders.delete("cookie");
        } else {
          requestHeaders.set("cookie", cookieHeader);
        }
        response = NextResponse.next({ request: { headers: requestHeaders } });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        for (const [key, value] of Object.entries(headers)) {
          response.headers.set(key, value);
        }
      },
    },
  });

  // getUser() validates the token with the auth server; nothing may run between the client
  // creation and this call, or the session can drop at random.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // failOnDbError sends an auth error here. Signing out with scope "local" only clears this
  // browser's session cookies (the same as an expired cookie), so a GET is safe; it works even
  // when the token is rejected.
  if (pathname === SESSION_EXPIRED_PATH) {
    await supabase.auth.signOut({ scope: "local" });
    const next = safeNextPath(request.nextUrl.searchParams.get("next"), "/dashboard");
    const redirect = redirectWithCookies(
      new URL(`/login?next=${encodeURIComponent(next)}`, request.nextUrl),
      response,
    );
    // Like the sign-out action: the next login on this device never inherits the analytics choice.
    redirect.cookies.delete(ANALYTICS_CONSENT_COOKIE);
    return redirect;
  }

  const loginPath = loginRedirectFor(pathname, search, Boolean(user));
  if (loginPath) {
    return redirectWithCookies(new URL(loginPath, request.nextUrl), response);
  }

  return response;
}
