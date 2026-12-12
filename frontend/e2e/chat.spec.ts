import { test, expect, type Page } from "@playwright/test";

async function demoLogin(page: Page, name: string) {
  await page.goto("/");
  await page.getByText("Quick Demo Accounts").click();
  await page.getByRole("button", { name: new RegExp("@" + name) }).click();
  await expect(page.getByText("Demo OTP: 123456")).toBeVisible();
  await page.getByLabel("Verification code").fill("123456");
  await page.getByRole("button", { name: "Verify code" }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
  await expect(page.getByText("Reconnecting...")).toHaveCount(0);
}
test("two users exchange messages and logout survives reload", async ({
  page,
  browser,
}) => {
  const other = await browser.newPage();
  page.setDefaultTimeout(20000);
  other.setDefaultTimeout(20000);
  await demoLogin(page, "alice");
  await demoLogin(other, "bob");
  await page.getByRole("button", { name: /Bob Rivera/ }).click();
  await page.getByLabel("Message", { exact: true }).fill("hello bob");
  await page.getByTitle("Send message").click();
  await other.getByRole("button", { name: /Alice Chen/ }).click();
  await expect(other.locator("section").getByText("hello bob")).toBeVisible();
  await other.getByLabel("Message", { exact: true }).fill("hello alice");
  await other.getByTitle("Send message").click();
  await expect(page.getByText("hello alice").first()).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("hello alice").first()).toBeVisible();
  await page.getByTitle("Settings").click();
  await page.getByText("Log out", { exact: true }).click();
  await expect(page.getByText("Welcome to Signal")).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("Welcome to Signal")).toBeVisible();
  await other.close();
});

test("new user profile, PIN login, sessions and global logout", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByPlaceholder("+14155550123 or alice").fill("test_person");
  await page.getByText("Send code").click();
  await page.getByLabel("Verification code").fill("123456");
  await page.getByText("Verify code").click();
  await page.getByLabel("Display name").fill("Test Person");
  await page.getByLabel(/Registration Lock PIN/).fill("4938");
  await page.getByText("Finish setup").click();
  await page.getByTitle("Settings").click();
  await page.getByText("Log out", { exact: true }).click();
  await page.getByPlaceholder("+14155550123 or alice").fill("test_person");
  await page.getByText("Send code").click();
  await page.getByLabel("Verification code").fill("123456");
  await page.getByText("Verify code").click();
  await page.getByLabel("Signal PIN").fill("4938");
  await page.getByText("Verify PIN").click();
  await page.getByTitle("Settings").click();
  await page.getByText("Privacy").click();
  await page.getByText("Remove PIN").click();
  await page.getByLabel("Current PIN").fill("4938");
  await page.getByText("Confirm removal").click();
  await expect(page.getByText("Registration Lock is off.")).toBeVisible();
  await page.getByText("Active Sessions").click();
  await expect(page.getByText("This device")).toBeVisible();
  await page.getByText("Sign out of all devices").click();
  await expect(page.getByText("Welcome to Signal")).toBeVisible();
});

test("simultaneous unauthorized requests share a refresh and retry", async ({
  page,
}) => {
  await demoLogin(page, "maya");
  await expect(
    page.getByRole("button", { name: /Engineering Team/ }),
  ).toBeVisible();
  await expect(page.locator("section time").first()).toBeVisible();
  let count = 0;
  let firstToken = "";
  const blocked = new Set<string>();
  let release!: () => void;
  const both = new Promise<void>((resolve) => {
    release = resolve;
  });
  page.on("request", (r) => {
    if (r.url().endsWith("/api/auth/refresh") && r.method() === "POST") count++;
  });
  await page.route(
    /\/api\/(auth\/sessions|conversations\/[^/]+\/messages)$/,
    async (route) => {
      const r = route.request();
      if (r.method() !== "GET") return route.continue();
      firstToken ||= r.headers().authorization;
      if (r.headers().authorization !== firstToken) return route.continue();
      blocked.add(r.url());
      if (blocked.size === 2) release();
      await both;
      await route.fulfill({
        status: 401,
        json: { detail: "expired" },
        headers: { "Access-Control-Allow-Origin": "http://127.0.0.1:3137" },
      });
    },
  );
  const name = await page.locator("section h2").first().innerText();
  await page
    .getByRole("button", {
      name: name === "Engineering Team" ? /Alice Chen/ : /Engineering Team/,
    })
    .click();
  await page.getByTitle("Settings").click();
  await page.getByText("Active Sessions").click();
  await expect(page.getByText("This device")).toBeVisible();
  expect(blocked.size).toBe(2);
  expect(count).toBe(1);
});

test("failed refresh clears protected UI and redirects once", async ({
  page,
}) => {
  await demoLogin(page, "david");
  await expect(page.locator("section time").first()).toBeVisible();
  let refreshes = 0;
  await page.route(/\/api\/auth\/(sessions|refresh)$/, (route) => {
    if (route.request().method() === "OPTIONS") return route.continue();
    if (route.request().url().endsWith("/refresh")) refreshes++;
    return route.fulfill({
      status: 401,
      json: { detail: "expired" },
      headers: { "Access-Control-Allow-Origin": "http://127.0.0.1:3137" },
    });
  });
  await page.getByTitle("Settings").click();
  await page.getByText("Active Sessions").click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByText("Session expired. Please sign in again."),
  ).toBeVisible();
  await expect(page.getByText("Quick Demo Accounts")).toBeVisible();
  expect(refreshes).toBe(1);
});

test("image and document uploads appear once and download privately", async ({
  page,
  browser,
}) => {
  page.on("response", async (response) => {
    if (response.url().includes("/messages/media"))
      console.log("MEDIA", response.status(), await response.text());
  });
  const other = await browser.newPage();
  await demoLogin(page, "alice");
  await demoLogin(other, "bob");
  await page.getByRole("button", { name: /Bob Rivera/ }).click();
  await other.getByRole("button", { name: /Alice Chen/ }).click();
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7ZkXcAAAAASUVORK5CYII=",
    "base64",
  );
  await page.locator("#chat-drop-input").setInputFiles({
    name: "sample.png",
    mimeType: "image/png",
    buffer: image,
  });
  await page.getByLabel("Message", { exact: true }).fill("Photo caption");
  await page.getByTitle("Send message").click();
  await expect(
    page.getByRole("button", { name: "Open sample.png" }),
  ).toHaveCount(1);
  await expect(
    other.getByRole("button", { name: "Open sample.png" }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Open sample.png" }).click();
  await expect(
    page.getByRole("dialog", { name: "Image viewer" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("#chat-drop-input").setInputFiles({
    name: "readme.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\n%%EOF"),
  });
  await page.getByTitle("Send message").click();
  await expect(other.getByTitle("Download readme.pdf")).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /Bob Rivera/ }).click();
  await expect(
    page.getByRole("button", { name: "Open sample.png" }),
  ).toHaveCount(1);
  await other.close();
});

const voiceTest = test.extend({
  launchOptions: [
    {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    },
    { scope: "worker" },
  ],
});

voiceTest(
  "record, upload, and play browser audio in another session",
  async ({ page, browser }) => {
    const recipient = await browser.newPage();
    try {
      await demoLogin(page, "alice");
      await demoLogin(recipient, "bob");
      await page.getByRole("button", { name: /Bob Rivera/ }).click();
      await recipient.getByRole("button", { name: /Alice Chen/ }).click();
      const record = page.getByTitle("Record voice note");
      const send = page.getByTitle("Send voice note");
      await record.click();
      await expect(send).toBeEnabled();
      await page.getByTitle("Cancel recording").click();
      await expect(record).toBeVisible();

      await record.click();
      await expect(send).toBeEnabled();
      await expect(page.getByText("00:02", { exact: true })).toBeVisible();
      const uploaded = page.waitForResponse(
        (response) =>
          response.url().endsWith("/messages/media") &&
          response.request().method() === "POST",
      );
      await send.click();
      const response = await uploaded;
      expect(response.status()).toBe(201);
      expect(response.request().headers()["content-type"]).toMatch(
        /^multipart\/form-data; boundary=/,
      );
      const {
        attachments: [attachment],
      } = await response.json();
      expect(attachment.mime_type).toBe("audio/webm");

      const play = recipient.getByTitle("Play voice note").last();
      await expect(play).toBeEnabled();
      const slider = recipient
        .getByRole("slider", { name: "Seek voice note" })
        .last();
      await expect(slider).toHaveAttribute("aria-valuemax", /^[2-9]\d*$/);
      await slider.click();
      await expect(slider).toHaveAttribute("aria-valuenow", /^[1-9]\d*$/);
      await slider.press("ArrowLeft");
      await play.click();
      await expect(recipient.getByTitle("Pause voice note")).toBeVisible();
      await expect
        .poll(() =>
          recipient
            .locator("audio")
            .last()
            .evaluate((element: HTMLAudioElement) => element.currentTime),
        )
        .toBeGreaterThan(0.2);
    } finally {
      await recipient.close();
    }
  },
);
