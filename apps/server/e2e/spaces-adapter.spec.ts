import { expect, test } from "@playwright/test";
import { adminJson as json, signInUi } from "./admin";

test.describe("default-Space adapter", () => {
  test("the current Board UI still loads records when it sends no Space header", async ({ page, baseURL }) => {
    const origin = baseURL!;
    await signInUi(page, origin);

    const created = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title: "Adapter keeps old UI", kind: "task", body: "no space header" }),
    });
    expect(created.res.status).toBe(201);

    await page.reload();
    await expect(page.getByText("Adapter keeps old UI")).toBeVisible();

    const listed = await json(origin, "/api/board");
    expect(listed.res.status).toBe(200);
    const notes = listed.body.notes as { title: string }[];
    expect(notes.some((note) => note.title === "Adapter keeps old UI")).toBe(true);

    const spaces = await json(origin, "/api/spaces");
    expect(spaces.res.status).toBe(200);
    expect(spaces.body.addSpaceEnabled).toBe(false);
  });
});
