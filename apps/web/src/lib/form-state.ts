import type { RawValues } from "@/lib/form-values";

// The state every dashboard edit form shares with its server action (useActionState).

type FormStatus = "idle" | "saved" | "error" | "conflict" | "not_found";

export type FormState = {
  status: FormStatus;
  message?: string;
  // What the user submitted, so the form keeps the input after an error or a conflict.
  values?: RawValues;
  // The version the next save sends. On a conflict it stays the originally loaded value, so a
  // second click still conflicts instead of overwriting; the user must reload (Reload calls
  // router.refresh(), which brings the server's newer version as props, see formView).
  updatedAt?: string;
  // Changes on every response; the form uses it as its key so React remounts it with `values`
  // (React 19 resets an uncontrolled form after an action).
  round: number;
};

export const INITIAL_FORM_STATE: FormState = { status: "idle", round: 0 };

export function nextFormState(prev: FormState, patch: Omit<FormState, "round">): FormState {
  return { ...patch, round: prev.round + 1 };
}

export type FormView = {
  values: RawValues;
  updatedAt?: string;
  shown: FormState;
  key: string;
};

// What an edit form renders, from its action state and the server's props. After a conflict,
// Reload (router.refresh()) brings a newer server version as props; once that version differs
// from the one the state was saving against, the props win and the conflict message is hidden.
// A plain conflict does not revalidate the page, so the versions are equal and the user's input
// stays. A saved state always wins, so a lagging prop never hides "Saved.". The key changes on
// every action response and every fresh server version, so the uncontrolled inputs remount.
export function formView(
  state: FormState,
  initial: RawValues,
  initialUpdatedAt?: string,
): FormView {
  const key = `${state.round}:${initialUpdatedAt ?? ""}`;
  const reloaded =
    state.status !== "saved" &&
    state.updatedAt !== undefined &&
    initialUpdatedAt !== undefined &&
    state.updatedAt !== initialUpdatedAt;
  if (reloaded) {
    return {
      values: initial,
      updatedAt: initialUpdatedAt,
      shown: { status: "idle", round: state.round },
      key,
    };
  }
  return {
    values: state.values ?? initial,
    updatedAt: state.updatedAt ?? initialUpdatedAt,
    shown: state,
    key,
  };
}
