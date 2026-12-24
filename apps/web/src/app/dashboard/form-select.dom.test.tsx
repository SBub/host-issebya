import { Theme } from "@radix-ui/themes";
import { screen } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseOption } from "@/testing/radix";
import { FormSelect } from "@/app/dashboard/form-select";

// FormSelect submits the real value through its hidden input (an empty value included, which a
// Radix item cannot hold), shows the chosen label in the server HTML and keeps `required`.

const OPTIONS = [
  { value: "", label: "Whole property" },
  { value: "u1", label: "Garden" },
];

afterEach(cleanup);

function form(): HTMLFormElement {
  const found = document.querySelector("form");
  if (!found) throw new Error("no form");
  return found;
}

function trigger(): HTMLElement {
  return screen.getByRole("combobox", { name: /Applies to/ });
}

describe("FormSelect", () => {
  it("submits the empty value of the whole property, not the internal item value", () => {
    render(
      <form>
        <FormSelect label="Applies to" name="applies_to" defaultValue="" options={OPTIONS} />
      </form>,
      { wrapper: Theme },
    );
    expect(trigger().textContent).toContain("Whole property");
    expect(new FormData(form()).get("applies_to")).toBe("");
  });

  it("submits the chosen option and shows its label", () => {
    render(
      <form>
        <FormSelect label="Applies to" name="applies_to" defaultValue="" options={OPTIONS} />
      </form>,
      { wrapper: Theme },
    );
    act(() => chooseOption(trigger(), "u1"));
    expect(trigger().textContent).toContain("Garden");
    expect(new FormData(form()).get("applies_to")).toBe("u1");
  });

  it("reports the real value when controlled and follows the given value", () => {
    const onChange = vi.fn();
    function Controlled() {
      const [value, setValue] = useState("u1");
      return (
        <form>
          <FormSelect
            label="Applies to"
            name="applies_to"
            value={value}
            onValueChange={(next) => {
              onChange(next);
              setValue(next);
            }}
            options={OPTIONS}
          />
        </form>
      );
    }
    render(<Controlled />, { wrapper: Theme });
    expect(new FormData(form()).get("applies_to")).toBe("u1");
    act(() => chooseOption(trigger(), "__empty__"));
    expect(onChange).toHaveBeenLastCalledWith("");
    expect(new FormData(form()).get("applies_to")).toBe("");
    expect(trigger().textContent).toContain("Whole property");
  });

  it("blocks the submit while a required select has no value", () => {
    render(
      <form>
        <FormSelect
          label="Applies to"
          name="country"
          required
          placeholder="Choose a country"
          options={[{ value: "u1", label: "Garden" }]}
        />
      </form>,
      { wrapper: Theme },
    );
    expect(trigger().textContent).toContain("Choose a country");
    expect(form().checkValidity()).toBe(false);
    act(() => chooseOption(trigger(), "u1"));
    expect(form().checkValidity()).toBe(true);
    expect(new FormData(form()).get("country")).toBe("u1");
  });

  it("puts the chosen label and the submitted value in the server HTML", () => {
    const html = renderToStaticMarkup(
      <Theme>
        <form>
          <FormSelect label="Applies to" name="applies_to" defaultValue="u1" options={OPTIONS} />
        </form>
      </Theme>,
    );
    expect(html).toContain("Garden");
    expect(html).toMatch(/<input type="hidden" name="applies_to" value="u1"\/?>/);
  });
});
