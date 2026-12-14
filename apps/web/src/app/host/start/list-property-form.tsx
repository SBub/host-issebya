"use client";

import Link from "next/link";
import { useActionState } from "react";
import { listProperty, type ListPropertyState } from "@/app/host/start/actions";

export function ListPropertyForm() {
  const [state, formAction, pending] = useActionState<ListPropertyState, FormData>(
    listProperty,
    {},
  );

  if (state.error === "already-owner") {
    return (
      <p>
        You already have a host profile. <Link href="/dashboard">Go to your dashboard</Link>
      </p>
    );
  }

  return (
    <form action={formAction}>
      <label>
        Business name <input name="name" required maxLength={200} />
      </label>{" "}
      <button type="submit" disabled={pending}>
        List your property
      </button>
      {state.error ? <p role="alert">{state.error}</p> : null}
    </form>
  );
}
