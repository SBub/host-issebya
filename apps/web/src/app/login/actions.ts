"use server";

import { redirect } from "next/navigation";
import { syncConsentAtLogin } from "@/lib/analytics-consent-store";
import { safeNextPath } from "@/lib/safe-next";
import { createClient } from "@/lib/supabase/server";

export type LoginState = {
  step: "email" | "code";
  email: string;
  next: string;
  error?: string;
};

const CODE_PATTERN = /^\d{6}$/;

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

export async function sendCode(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = field(formData, "email").trim().toLowerCase();
  const next = field(formData, "next");
  if (!email) {
    return { step: "email", email, next, error: "Enter your email address." };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true },
  });
  if (error) {
    return { step: "email", email, next, error: error.message };
  }
  return { step: "code", email, next };
}

export async function verifyCode(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = field(formData, "email").trim().toLowerCase();
  const next = field(formData, "next");
  const token = field(formData, "code").trim();
  if (!CODE_PATTERN.test(token)) {
    return { step: "code", email, next, error: "Enter the 6-digit code from the email." };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.verifyOtp({ email, token, type: "email" });
  if (error) {
    return { step: "code", email, next, error: error.message };
  }
  await syncConsentAtLogin(supabase);
  redirect(safeNextPath(next, "/dashboard"));
}
