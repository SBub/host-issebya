import { Theme } from "@radix-ui/themes";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const FOLDER = `${TENANT_ID}/${UNIT_ID}`;

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  addUnitPhotoAction: vi.fn(),
  // What the row lookup after a failed action call finds.
  row: null as unknown,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/app/dashboard/units/[unitId]/photos/actions", () => ({
  addUnitPhotoAction: mocks.addUnitPhotoAction,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    storage: { from: () => ({ upload: mocks.upload, remove: mocks.remove }) },
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: mocks.row, error: null }),
      };
      return chain;
    },
  }),
}));

const { PhotoUploader } = await import("@/app/dashboard/units/[unitId]/photos/photo-uploader");

function renderUploader(remaining = 20) {
  return render(
    <Theme>
      <PhotoUploader unitId={UNIT_ID} folder={FOLDER} remaining={remaining} />
    </Theme>,
  );
}

function pick(...files: File[]) {
  fireEvent.change(screen.getByLabelText("Photos to upload"), { target: { files } });
  fireEvent.click(screen.getByRole("button", { name: "Upload photos" }));
}

const png = (name: string) => new File(["png"], name, { type: "image/png" });

const PATH_PATTERN = new RegExp(`^${FOLDER}/[0-9a-f-]{36}\\.png$`);

describe("PhotoUploader", () => {
  beforeEach(() => {
    mocks.refresh.mockReset();
    mocks.upload.mockReset().mockResolvedValue({ data: {}, error: null });
    mocks.remove.mockReset().mockResolvedValue({ data: [], error: null });
    mocks.addUnitPhotoAction.mockReset().mockResolvedValue({ ok: true });
    mocks.row = null;
  });
  afterEach(cleanup);

  it("refuses a GIF in a red callout and uploads nothing", async () => {
    renderUploader();
    pick(new File(["gif"], "cat.gif", { type: "image/gif" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "cat.gif: Choose a JPEG, PNG or WebP image.",
    );
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.addUnitPhotoAction).not.toHaveBeenCalled();
  });

  it("uploads each file into the unit's folder, then registers it", async () => {
    renderUploader();
    pick(png("a.png"), png("b.png"));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    const paths = mocks.upload.mock.calls.map((call) => call[0] as string);
    for (const path of paths) {
      expect(path).toMatch(PATH_PATTERN);
    }
    expect(new Set(paths).size).toBe(2);
    expect(mocks.upload.mock.calls[0]?.[2]).toEqual({ contentType: "image/png", upsert: false });
    expect(mocks.addUnitPhotoAction.mock.calls).toEqual(paths.map((path) => [UNIT_ID, path, null]));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("uploads only as many files as still fit and says so", async () => {
    renderUploader(1);
    pick(png("a.png"), png("b.png"), png("c.png"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Only 1 more photo fits; 2 files were not uploaded.",
    );
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  it("shows the action's message when the row is refused", async () => {
    mocks.addUnitPhotoAction.mockResolvedValue({
      ok: false,
      message: "A unit can have at most 20 photos.",
    });
    renderUploader();
    pick(png("a.png"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "a.png: A unit can have at most 20 photos.",
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("removes the object when the action call fails and no row points at it", async () => {
    mocks.addUnitPhotoAction.mockRejectedValue(new Error("network"));
    renderUploader();
    pick(png("a.png"));
    await screen.findByRole("alert");
    const path = mocks.upload.mock.calls[0]?.[0] as string;
    expect(mocks.remove).toHaveBeenCalledWith([path]);
  });

  it("keeps the object when the row was written before the call failed", async () => {
    mocks.addUnitPhotoAction.mockRejectedValue(new Error("network"));
    mocks.row = { id: "row" };
    renderUploader();
    pick(png("a.png"));
    await screen.findByRole("alert");
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("shows a storage refusal", async () => {
    mocks.upload.mockResolvedValue({ data: null, error: { message: "new row violates policy" } });
    renderUploader();
    pick(png("a.png"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "a.png: new row violates policy",
    );
    expect(mocks.addUnitPhotoAction).not.toHaveBeenCalled();
  });

  it("is disabled when the unit has 20 photos", () => {
    renderUploader(0);
    expect(
      (screen.getByRole("button", { name: "Upload photos" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByLabelText("Photos to upload") as HTMLInputElement).disabled).toBe(true);
  });
});
