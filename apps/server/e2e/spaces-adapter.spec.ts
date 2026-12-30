import { expect, test } from "@playwright/test";
import { adminJson as json, signInUi } from "./admin";

test.describe("Space header on record payloads", () => {
  test("record REST requires a Space header and returns spaceId and spaceSlug", async ({ page, baseURL }) => {
    const origin = baseURL!;
    await signInUi(page, origin);

    const title = `Space fields ${Date.now()}`;
    const created = await json(origin, "/api/board", {
      method: "POST",
      body: JSON.stringify({ title, kind: "task", body: "space fields" }),
    });
    expect(created.res.status).toBe(201);
    expect(created.body.note.spaceId).toBe("spc_default");
    expect(created.body.note.spaceSlug).toBe("default");

    await page.reload();
    await expect(page.getByText(title)).toBeVisible();

    const listed = await json(origin, "/api/board");
    expect(listed.res.status).toBe(200);
    const notes = listed.body.notes as { title: string; spaceId: string; spaceSlug: string }[];
    const note = notes.find((item) => item.title === title);
    expect(note?.spaceId).toBe("spc_default");
    expect(note?.spaceSlug).toBe("default");

    const missing = await json(origin, "/api/board", { headers: { "X-Open-MCP-Space": "" } });
    expect(missing.res.status).toBe(400);
    expect(missing.body.code).toBe("space_required");

    const spaces = await json(origin, "/api/spaces");
    expect(spaces.res.status).toBe(200);
    expect(spaces.body.addSpaceEnabled).toBe(true);
  });
});
