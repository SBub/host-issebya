// The state every dashboard edit form shares with its server action (useActionState).

type FormStatus = "idle" | "saved" | "error" | "conflict" | "not_found";

export type FormState = {
  status: FormStatus;
  message?: string;
  // What the user submitted, so the form keeps the input after an error or a conflict.
  values?: Record<string, string>;
  // The version the next save sends. On a conflict it stays the originally loaded value, so a
  // second click still conflicts instead of overwriting; the user must reload.
  updatedAt?: string;
  // Changes on every response; the form uses it as its key so React remounts it with `values`
  // (React 19 resets an uncontrolled form after an action).
  round: number;
};

export const INITIAL_FORM_STATE: FormState = { status: "idle", round: 0 };

export function nextFormState(prev: FormState, patch: Omit<FormState, "round">): FormState {
  return { ...patch, round: prev.round + 1 };
}
