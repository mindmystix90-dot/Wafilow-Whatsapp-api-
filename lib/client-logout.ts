"use client";

import { signOut } from "next-auth/react";
import { sanitizeLogoutRedirectUrl } from "@/lib/navigation";

export interface LogoutDependencies {
  signOutFn?: typeof signOut;
  navigateFn?: (url: string) => void;
  getOrigin?: () => string | undefined;
}

/**
 * Performs a real NextAuth sign-out that invalidates the server session cookie
 * via /api/auth/signout and performs a hard browser navigation to clear client caches.
 */
export async function executeSecureLogout(
  callbackUrl = "/login",
  deps: LogoutDependencies = {}
): Promise<string> {
  const signOutFn = deps.signOutFn ?? signOut;
  const currentOrigin =
    deps.getOrigin?.() ??
    (typeof window !== "undefined" ? window.location.origin : undefined);

  const navigateFn =
    deps.navigateFn ??
    ((url: string) => {
      if (typeof window !== "undefined") {
        window.location.assign(url);
      }
    });

  const safeFallback = sanitizeLogoutRedirectUrl(callbackUrl, "/login", currentOrigin);

  try {
    const result = await signOutFn({
      callbackUrl: safeFallback,
      redirect: false,
    });

    const targetUrl = sanitizeLogoutRedirectUrl(
      result?.url,
      safeFallback,
      currentOrigin
    );

    navigateFn(targetUrl);
    return targetUrl;
  } catch {
    // Fallback to NextAuth's built-in redirect sign-out flow so session cookie is still cleared
    await signOutFn({ callbackUrl: safeFallback, redirect: true });
    return safeFallback;
  }
}
