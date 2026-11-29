export const VIEWPORT = { width: 1280, height: 800 };

const CURSOR_COLOR = "#b4501f";

function showCursor(color) {
  addEventListener("DOMContentLoaded", () => {
    const dot = document.createElement("div");
    dot.style.cssText =
      "position:fixed;z-index:2147483647;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;" +
      `background:${color}55;border:2px solid ${color};pointer-events:none;left:640px;top:400px;` +
      "transition:transform .12s";
    document.documentElement.appendChild(dot);
    addEventListener(
      "mousemove",
      (event) => {
        dot.style.left = `${event.clientX}px`;
        dot.style.top = `${event.clientY}px`;
      },
      true,
    );
    addEventListener("mousedown", () => (dot.style.transform = "scale(.6)"), true);
    addEventListener("mouseup", () => (dot.style.transform = "scale(1)"), true);
  });
}

/** Records one scene in a fresh browser context signed in as the local developer. */
export async function recordScene(browser, { origin, dir }, scene) {
  const context = await browser.newContext({ viewport: VIEWPORT, recordVideo: { dir, size: VIEWPORT } });
  await context.request.post(`${origin}/api/auth/dev`);
  await context.addInitScript(showCursor, CURSOR_COLOR);
  const page = await context.newPage();
  try {
    const result = await scene(actor(page), origin);
    return { result, video: page.video() };
  } catch (error) {
    await page.screenshot({ path: `${dir}/failure.png` });
    throw error;
  } finally {
    await context.close();
  }
}

function actor(page) {
  const glide = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error("The element to point at is not visible");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 20 });
    await page.waitForTimeout(250);
  };
  const tap = async (locator) => {
    await glide(locator);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(400);
  };
  const pause = (ms) => page.waitForTimeout(ms);
  return { page, glide, tap, pause };
}

export async function createProject({ page, glide, tap, pause }, origin) {
  await page.goto(origin);
  const id = page.getByRole("textbox", { name: "Project ID" });
  await id.waitFor();
  await page.mouse.move(640, 400);
  await pause(1500);
  await tap(id);
  await id.pressSequentially("design-system", { delay: 70 });
  const repo = page.getByRole("textbox", { name: "GitHub repository" });
  await tap(repo);
  await repo.pressSequentially("acme/design-system", { delay: 60 });
  await pause(500);
  await tap(page.getByRole("button", { name: "Create project" }));
  await page.getByText("Copy this token now.").waitFor();
  const token = ((await page.locator("pre").first().textContent()) ?? "").trim();
  await pause(1200);
  await glide(page.locator("pre").nth(1));
  await pause(3000);
  await tap(page.getByRole("link", { name: /design-system/ }));
  await page.getByText("No builds yet").waitFor();
  await pause(1500);
  return token;
}

export async function showBaseline({ page, tap, pause }, origin) {
  await page.goto(`${origin}/projects/design-system`);
  await page.getByRole("link", { name: /#1/ }).waitFor();
  await page.mouse.move(640, 400);
  await pause(1500);
  await tap(page.getByRole("link", { name: /#1/ }));
  await page.getByRole("heading", { name: "Build #1" }).waitFor();
  await page.locator('ul[aria-label="Snapshots"] img').first().waitFor();
  await pause(2000);
  await page.mouse.move(640, 500, { steps: 10 });
  for (const delta of [...Array(6).fill(120), ...Array(6).fill(-120)]) {
    await page.mouse.wheel(0, delta);
    await pause(120);
  }
  await pause(1500);
}

async function dragSwipe(page, dialog) {
  const slider = await dialog.getByRole("slider", { name: "Swipe position" }).boundingBox();
  if (!slider) throw new Error("The swipe slider is not visible");
  const y = slider.y + Math.min(slider.height / 2, 34);
  const at = (fraction) => slider.x + slider.width * fraction;
  await page.mouse.move(at(0.5), y, { steps: 15 });
  await page.mouse.down();
  for (const [fraction, steps] of [
    [0.08, 35],
    [0.6, 45],
    [0.25, 30],
  ]) {
    await page.mouse.move(at(fraction), y, { steps });
    await page.waitForTimeout(300);
  }
  await page.mouse.up();
}

export async function reviewChanges({ page, tap, pause }, origin) {
  await page.goto(`${origin}/projects/design-system`);
  await page.getByRole("link", { name: /#2/ }).waitFor();
  await page.mouse.move(640, 400);
  await pause(1500);
  await tap(page.getByRole("link", { name: /#2/ }));
  await page.getByRole("heading", { name: "Build #2" }).waitFor();
  await page.locator('ul[aria-label="Snapshots"] img').first().waitFor();
  await pause(2000);
  const projectList = page
    .locator('ul[aria-label="Snapshots"] li')
    .filter({ hasText: "Projects" })
    .filter({ hasText: "1280px" });
  await tap(projectList.locator("button"));
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await pause(2500);
  await tap(dialog.getByRole("button", { name: "Side by side" }));
  await pause(2500);
  await tap(dialog.getByRole("button", { name: "Swipe" }));
  await pause(700);
  await dragSwipe(page, dialog);
  await pause(1000);
  await tap(dialog.getByRole("button", { name: /^Accept/ }));
  await pause(1500);
  await tap(dialog.getByRole("button", { name: "Close" }));
  await pause(1200);
  page.once("dialog", (confirmation) => confirmation.accept());
  await tap(page.getByRole("button", { name: /Accept all/ }));
  await page.getByText("Accepted").first().waitFor();
  await pause(2500);
}
