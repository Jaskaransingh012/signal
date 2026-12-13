import { test, expect, type Locator, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

async function submitDemoAuth(page: Page, button: Locator, endpoint: string) {
  const submit = () =>
    Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/auth/${endpoint}`) &&
          response.request().method() === "POST",
      ),
      button.click(),
    ]).then(([response]) => response);
  let response = await submit();
  const deadline = Date.now() + 65_000;
  while (response.status() === 429) {
    const wait = Number(response.headers()["retry-after"]) * 1000;
    if (!wait || Date.now() + wait > deadline) break;
    // The suite shares the server's per-IP quota. Wait just past its reset.
    await new Promise((resolve) => setTimeout(resolve, wait + 250));
    response = await submit();
  }
  expect(response.status(), `POST /api/auth/${endpoint}`).toBe(200);
}

async function enterDeliveredCode(page: Page, identifier: string) {
  await page.getByPlaceholder("Phone number or email").fill(identifier);
  await submitDemoAuth(page, page.getByText("Send code"), "request-otp");
  const key = createHash("sha256").update(identifier).digest("hex");
  const code = await readFile(
    join(process.env.CHAT_E2E_DIR!, "otp", key),
    "utf8",
  );
  await page.getByLabel("Verification code").fill(code);
  await submitDemoAuth(
    page,
    page.getByRole("button", { name: "Verify code" }),
    "verify-otp",
  );
}

async function demoLogin(page: Page, identifier: string) {
  await page.goto("/");
  const fixtures: Record<string, string> = {
    alice: "+15550101",
    bob: "+15550102",
    maya: "+15550103",
    david: "+15550104",
    elena: "+15550105",
  };
  const enrollment = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/keys/bundle") &&
      response.request().method() === "PUT",
  );
  await enterDeliveredCode(page, fixtures[identifier] ?? identifier);
  expect((await enrollment).ok()).toBe(true);
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
  await expect(
    page.getByText("Live updates disconnected. Reconnecting…"),
  ).toHaveCount(0);
}

test("live reactions, quoted replies, timers and layered shortcuts", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const bob = await browser.newPage();
  const row = (tab: Page, content: string) =>
    tab
      .locator("[data-message-id]")
      .filter({ has: tab.getByText(content, { exact: true }) });
  const composer = (tab: Page) =>
    tab.getByRole("textbox", { name: "Message", exact: true });
  try {
    await page.clock.install();
    await demoLogin(page, "+15550101");
    await demoLogin(bob, "+15550102");
    await page.getByRole("button", { name: /^Bob Rivera/ }).click();
    await bob.getByRole("button", { name: /^Alice Chen/ }).click();
    await composer(bob).fill("A message for the quote");
    await composer(bob).press("Enter");
    const original = row(page, "A message for the quote").first();
    await original.hover();
    await original.getByRole("button", { name: "React to message" }).click();
    await original
      .getByRole("button", { name: "React ❤️", exact: true })
      .click();
    await expect(
      row(bob, "A message for the quote").getByRole("button", {
        name: "❤️ 1 reactions",
      }),
    ).toBeVisible();
    await original.getByTitle("Who reacted").click();
    await expect(
      original
        .getByRole("region", { name: "Reactions" })
        .getByText("You", { exact: true }),
    ).toBeVisible();
    await original.getByTitle("Remove your reaction").click();
    await expect(
      row(bob, "A message for the quote").getByRole("button", {
        name: "❤️ 1 reactions",
      }),
    ).toHaveCount(0);

    await original.hover();
    await original.getByRole("button", { name: "Reply to message" }).click();
    await expect(composer(page)).toBeFocused();
    await composer(page).pressSequentially("k?");
    await composer(page).press("ArrowLeft");
    await composer(page).press("Alt+ArrowUp");
    await expect(composer(page)).toHaveValue("k?");
    await expect(page.getByText("Replying to Bob Rivera")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+/");
    await expect(
      page.getByRole("dialog", { name: "Keyboard shortcuts" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "Keyboard shortcuts" }),
    ).toHaveCount(0);
    await expect(page.getByText("Replying to Bob Rivera")).toBeVisible();
    await composer(page).fill("A quoted response");
    await composer(page).press("Enter");
    const reply = row(page, "A quoted response");
    await expect(reply).toHaveCount(1);
    await expect(page.getByText("Replying to Bob Rivera")).toHaveCount(0);
    await expect(
      row(bob, "A quoted response").getByRole("button", {
        name: "Jump to original message",
      }),
    ).toBeVisible();
    await reply
      .getByRole("button", { name: "Jump to original message" })
      .click();
    await expect(original).toHaveClass(/ring-2/);

    await page.keyboard.press("ControlOrMeta+K");
    await expect(
      page.getByRole("textbox", { name: "Search conversations" }),
    ).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Shift+N");
    await expect(
      page.getByRole("dialog", { name: /add contact/i }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTitle("Chat info").click();
    await page
      .getByRole("combobox", { name: "Disappearing messages" })
      .selectOption("30");
    await expect(
      row(bob, "Alice Chen set disappearing messages to 30 seconds"),
    ).toBeVisible();
    await expect(
      bob.locator("header").getByTitle("Disappearing messages"),
    ).toHaveText("30s");

    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("complementary", { name: "Chat info" }),
    ).toHaveCount(0);
    await composer(bob).fill("This message has a deadline");
    await composer(bob).press("Enter");
    const expiring = row(page, "This message has a deadline");
    await expect(expiring.getByLabel("Disappearing message")).toBeVisible();
    await bob.getByTitle("Chat info").click();
    await bob
      .getByRole("combobox", { name: "Disappearing messages" })
      .selectOption("0");
    await expect(
      row(page, "Bob Rivera turned off disappearing messages"),
    ).toBeVisible();
    await page.clock.fastForward(32_000);
    await expect(expiring).toHaveCount(0);
    await expect(reply).toHaveCount(1);
  } finally {
    await bob.close();
  }
});
test("two users exchange messages and logout survives reload", async ({
  page,
  browser,
}) => {
  const other = await browser.newPage();
  page.setDefaultTimeout(20000);
  other.setDefaultTimeout(20000);
  const sent: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const value = payload.toString();
      if (value.includes('"type":"message:send"')) sent.push(value);
    }),
  );
  await demoLogin(page, "alice");
  await demoLogin(other, "bob");
  await page.getByRole("button", { name: /Bob Rivera/ }).click();
  await page.getByLabel("Message", { exact: true }).fill("hello bob");
  await page.getByTitle("Send message").click();
  await other.getByRole("button", { name: /Alice Chen/ }).click();
  await expect(other.locator("section").getByText("hello bob")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toContain("hello bob");
  expect(JSON.parse(sent[0])).toMatchObject({
    is_encrypted: true,
    encryption_metadata: { version: 1 },
  });
  await other.getByLabel("Message", { exact: true }).fill("hello alice");
  await other.getByTitle("Send message").click();
  await expect(page.getByText("hello alice").first()).toBeVisible();
  const openSafety = async (tab: Page) => {
    await tab.getByTitle("Chat info").click();
    await tab.getByRole("button", { name: "View safety number" }).click();
    const modal = tab.getByRole("dialog", { name: "Safety number" });
    await expect(modal.getByText(/^\d{5}$/)).toHaveCount(12);
    return modal;
  };
  const [aliceSafety, bobSafety] = await Promise.all([
    openSafety(page),
    openSafety(other),
  ]);
  expect(await aliceSafety.getByText(/^\d{5}$/).allTextContents()).toEqual(
    await bobSafety.getByText(/^\d{5}$/).allTextContents(),
  );
  const marker = aliceSafety.getByRole("checkbox", {
    name: "Mark as verified",
  });
  await marker.click();
  await expect(marker).toBeChecked();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("hello alice").first()).toBeVisible();
  const verifiedSafety = await openSafety(page);
  await expect(
    verifiedSafety.getByRole("checkbox", { name: "Mark as verified" }),
  ).toBeChecked();
  await verifiedSafety
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.getByTitle("Settings").click();
  await page.getByText("Log out", { exact: true }).click();
  await expect(page.getByText("Welcome to Signal")).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText("Welcome to Signal")).toBeVisible();
  await other.close();
});

test("a text story shares with a selected connection and supports private replies", async ({
  page,
  browser,
}) => {
  const viewer = await browser.newPage();
  try {
    await demoLogin(page, "alice");
    await demoLogin(viewer, "bob");
    await page.getByTitle("Stories", { exact: true }).click();
    await page.getByRole("button", { name: "Add story" }).click();
    await page
      .getByRole("textbox", { name: "Story text" })
      .fill("A story just for Bob");
    await page.getByLabel("Audience").selectOption("only");
    await page.getByRole("checkbox", { name: "Bob Rivera" }).check();
    await page.getByRole("button", { name: "Post story" }).click();
    await expect(
      page.getByRole("dialog", { name: "Add to your story" }),
    ).toHaveCount(0);

    await viewer.getByTitle("Stories", { exact: true }).click();
    await viewer.getByRole("button", { name: "Alice Chen" }).click();
    const story = viewer.getByRole("dialog", { name: "Story viewer" });
    await expect(story.getByText("A story just for Bob")).toBeVisible();
    await story
      .getByRole("textbox", { name: "Reply privately to Alice Chen" })
      .fill("A private story reply");
    await story.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      story.getByRole("textbox", { name: "Reply privately to Alice Chen" }),
    ).toHaveValue("");

    await page.getByRole("button", { name: /My Story/ }).click();
    const ownStory = page.getByRole("dialog", { name: "Story viewer" });
    await ownStory.getByRole("button", { name: "Viewed by 1" }).click();
    await expect(ownStory.getByText("Bob Rivera")).toBeVisible();
    await ownStory.getByRole("button", { name: "Close story" }).click();
    await page.getByTitle("Chats", { exact: true }).click();
    await page.getByRole("button", { name: /Bob Rivera/ }).click();
    await expect(
      page.locator("section").getByText("A private story reply"),
    ).toBeVisible();
    await expect(page.getByText("Reply to Alice Chen’s story")).toBeVisible();
  } finally {
    await viewer.close();
  }
});

test("new user profile, PIN login, sessions and global logout", async ({
  page,
}) => {
  await page.goto("/");
  await enterDeliveredCode(page, "test-person@example.test");
  await page.getByLabel("Display name").fill("Test Person");
  await page.getByLabel("Username").fill("test_person");
  await page.getByText("Finish setup").click();
  await expect(
    page.getByRole("heading", { name: "Create your Signal PIN" }),
  ).toBeVisible();
  await page.reload();
  await page.getByLabel("Signal PIN", { exact: true }).fill("4938");
  await page.getByLabel("Confirm PIN").fill("4938");
  await page.getByRole("button", { name: "Create PIN", exact: true }).click();
  await page.getByTitle("Settings").click();
  await page.getByText("Log out", { exact: true }).click();
  await enterDeliveredCode(page, "test-person@example.test");
  await page.getByLabel("Signal PIN").fill("4938");
  await page.getByText("Verify PIN").click();
  await page.getByTitle("Settings").click();
  await page.getByText("Privacy").click();
  await expect(page.getByText("Remove PIN")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Change PIN" })).toBeVisible();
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
  await expect(page.getByPlaceholder("Phone number or email")).toBeVisible();
  expect(refreshes).toBe(1);
});

test("image and document uploads appear once and download privately", async ({
  page,
  browser,
}) => {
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

async function trackCallMedia(tab: Page, failFirstCameraRequest = false) {
  await tab.addInitScript((failCamera) => {
    const original = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    const tracks: MediaStreamTrack[] = [];
    Reflect.set(window, "videoCallTracks", tracks);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (failCamera && constraints?.video) {
        failCamera = false;
        throw new DOMException("Webcam busy", "NotReadableError");
      }
      // Keep fake feeds cheap enough to decode six mesh streams on CI runners.
      const stream = await original({
        ...constraints,
        video: constraints?.video
          ? { width: 320, height: 180, frameRate: 10 }
          : false,
      });
      tracks.push(...stream.getTracks());
      return stream;
    };
  }, failFirstCameraRequest);
}

function callTrackStates(tab: Page) {
  return tab.evaluate(() =>
    (Reflect.get(window, "videoCallTracks") as MediaStreamTrack[]).map(
      (track) => `${track.kind}:${track.readyState}`,
    ),
  );
}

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
      expect(attachment.mime_type).toBe("application/octet-stream");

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

voiceTest(
  "voice call negotiates early ICE, stays live when docked, and releases the microphone",
  async ({ page, browser }) => {
    const other = await browser.newPage();
    const watchMic = (tab: Page) =>
      tab.addInitScript(() => {
        const original = navigator.mediaDevices.getUserMedia.bind(
          navigator.mediaDevices,
        );
        const tracks: MediaStreamTrack[] = [];
        Reflect.set(window, "callTestTracks", tracks);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          if (Reflect.get(window, "callTestDenyMic")) {
            throw new DOMException("Denied by test", "NotAllowedError");
          }
          const stream = await original(constraints);
          tracks.push(...stream.getAudioTracks());
          return stream;
        };
      });
    const microphone = (tab: Page) =>
      tab.evaluate(() =>
        (Reflect.get(window, "callTestTracks") as MediaStreamTrack[]).map(
          (track) => track.readyState,
        ),
      );
    let reordered = false;
    let delayOffer = false;
    try {
      await watchMic(page);
      await watchMic(other);
      await other.routeWebSocket(/\/ws$/, (route) => {
        const server = route.connectToServer();
        let offer: string | Buffer | undefined;
        let offerDelivered = false;
        let fallback: ReturnType<typeof setTimeout> | undefined;
        server.onMessage((message) => {
          const event = JSON.parse(message.toString());
          if (delayOffer && event.type === "call:offer") {
            offer = message;
            fallback = setTimeout(() => {
              if (offer) route.send(offer);
              offer = undefined;
              offerDelivered = true;
            }, 2000);
            return;
          }
          route.send(message);
          if (delayOffer && event.type === "call:ice" && !offerDelivered) {
            reordered = true;
            if (offer) {
              clearTimeout(fallback);
              route.send(offer);
              offer = undefined;
              offerDelivered = true;
            }
          }
        });
        route.onClose(() => {
          clearTimeout(fallback);
          server.close();
        });
      });
      await demoLogin(page, "alice");
      await demoLogin(other, "bob");
      await page.getByRole("button", { name: /Bob Rivera/ }).click();
      await other.getByRole("button", { name: /Alice Chen/ }).click();

      const start = () =>
        page.getByTitle("Voice call", { exact: true }).click();
      const incoming = other.getByRole("dialog", {
        name: "Incoming voice call",
      });
      await start();
      await expect(incoming).toBeVisible();
      await expect.poll(() => microphone(page)).toEqual(["live"]);
      await page.getByTitle("End call").click();
      await expect(incoming).toHaveCount(0);
      await expect.poll(() => microphone(page)).toEqual(["ended"]);

      await start();
      await expect(incoming).toBeVisible();
      await expect.poll(() => microphone(page)).toEqual(["ended", "live"]);
      await other.getByTitle("Decline call").click();
      await expect(
        page.getByRole("dialog", { name: "Voice call" }),
      ).toHaveCount(0);
      await expect.poll(() => microphone(page)).toEqual(["ended", "ended"]);
      await expect.poll(() => microphone(other)).toEqual([]);

      await other.evaluate(() => Reflect.set(window, "callTestDenyMic", true));
      await start();
      await expect(incoming).toBeVisible();
      await expect
        .poll(() => microphone(page))
        .toEqual(["ended", "ended", "live"]);
      await incoming.getByTitle("Accept call").click();
      await expect(
        other.getByText(/Microphone permission was denied/),
      ).toBeVisible();
      await expect(
        page.getByRole("dialog", { name: "Voice call" }),
      ).toHaveCount(0);
      await expect
        .poll(() => microphone(page))
        .toEqual(["ended", "ended", "ended"]);
      await other.evaluate(() => Reflect.set(window, "callTestDenyMic", false));

      delayOffer = true;
      await start();
      await incoming.getByTitle("Accept call").click();
      const room = other.getByRole("dialog", { name: "Voice call" });
      await expect(room.getByTitle("Mute microphone")).toBeEnabled({
        timeout: 15000,
      });
      const audio = other.locator("main > audio");
      const currentTime = () =>
        audio.evaluate((element: HTMLAudioElement) => element.currentTime);
      await expect.poll(currentTime).toBeGreaterThan(0.2);
      expect(reordered).toBe(true);

      await audio.evaluate((element) => {
        element.dataset.callTest = "persistent";
      });
      await other.getByTitle("Minimize call").click();
      const bar = other.getByRole("region", { name: "Active call mini-bar" });
      await expect(bar).toBeVisible();
      await expect(audio).toHaveAttribute("data-call-test", "persistent");
      const timeAtDock = await currentTime();
      await other
        .getByLabel("Message", { exact: true })
        .fill("Still on the call");
      await other.getByTitle("Send message").click();
      await expect.poll(currentTime).toBeGreaterThan(timeAtDock + 0.2);
      await bar.getByTitle("Mute microphone").click();
      await expect(page.getByText("Peer muted", { exact: true })).toBeVisible();
      await bar.getByTitle("Expand call").click();
      await expect(room).toBeVisible();
      await expect(audio).toHaveAttribute("data-call-test", "persistent");

      await room.getByTitle("End call").click();
      await expect.poll(() => microphone(other)).toEqual(["ended"]);
      await expect
        .poll(() => microphone(page))
        .toEqual(["ended", "ended", "ended", "ended"]);
      await expect(
        other.getByText("Incoming voice call", { exact: true }).last(),
      ).toBeVisible();
      await other.getByTitle("Calls", { exact: true }).click();
      const history = other.locator("aside");
      await expect(
        history.getByText(/Incoming voice call/).first(),
      ).toBeVisible();
      await expect(
        history.getByRole("button", { name: "Missed", exact: true }),
      ).toBeVisible();

      delayOffer = false;
      await history
        .getByTitle("Call Alice Chen", { exact: true })
        .first()
        .click();
      await page.getByTitle("Accept call").click();
      await expect(room.getByTitle("Mute microphone")).toBeEnabled({
        timeout: 15000,
      });
      await page.close();
      await expect(room).toHaveCount(0);
      await expect.poll(() => microphone(other)).toEqual(["ended", "ended"]);
    } finally {
      await other.close();
    }
  },
);

test("add and open a contact by phone while live chat is disconnected", async ({
  page,
}) => {
  await page.route("**/api/auth/ws-ticket", (route) => route.abort());
  let listFetched!: () => void;
  const initialList = new Promise<void>((resolve) => {
    listFetched = resolve;
  });
  let releaseList!: () => void;
  const delayList = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  await page.route(
    "**/api/conversations",
    async (route) => {
      const response = await route.fetch();
      listFetched();
      await delayList;
      await route.fulfill({ response });
    },
    { times: 1 },
  );

  await page.goto("/");
  await enterDeliveredCode(page, "lookup-browser@example.test");
  await page.getByLabel("Display name").fill("Lookup Tester");
  await page.getByLabel("Username").fill("lookup_tester");
  await page.getByText("Finish setup").click();
  await page.getByLabel("Signal PIN", { exact: true }).fill("4938");
  await page.getByLabel("Confirm PIN").fill("4938");
  await page.getByRole("button", { name: "Create PIN", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
  await initialList;

  await page.getByTitle("Add contact").click();
  const dialog = page.getByRole("dialog", { name: "Add contact" });
  await dialog.getByLabel("Nickname").fill("Bobby");
  const lookup = dialog.getByLabel("Phone or username");
  await lookup.fill("00 1 (555) 010-2");
  await page.route(
    "**/api/conversations/direct",
    (route) =>
      route.fulfill({
        status: 503,
        headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin },
        json: { detail: "Temporarily unavailable" },
      }),
    { times: 1 },
  );
  await lookup.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText(
    "Could not open chat. Temporarily unavailable",
  );
  const history = page.waitForResponse(
    (response) =>
      /\/api\/conversations\/[^/]+\/messages$/.test(response.url()) &&
      response.ok(),
  );
  await lookup.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Bob Rivera" })).toBeVisible();
  await history;
  const list = page.waitForResponse("**/api/conversations");
  releaseList();
  await list;
  await expect(page.getByRole("heading", { name: "Bob Rivera" })).toBeVisible();

  await page.getByTitle("Add contact").click();
  await lookup.fill("@BOB");
  await expect(dialog.getByText("Saved", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/\+1 555-0102/)).toBeVisible();
  await lookup.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(
    "This user is already in your contacts.",
  );
});

test("group membership and admin controls update live across sessions", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const bob = await browser.newPage();
  const elena = await browser.newPage();
  try {
    await demoLogin(page, "alice");
    await demoLogin(bob, "bob");
    await demoLogin(elena, "elena");
    const group = (tab: Page) =>
      tab.getByRole("button", { name: /Engineering Team/ });
    for (const tab of [page, bob]) {
      await group(tab).click();
      await tab.getByTitle("Chat info").click();
    }
    const aliceInfo = page.getByRole("complementary", { name: "Chat info" });
    const bobInfo = bob.getByRole("complementary", { name: "Chat info" });
    const bobActions = aliceInfo.getByRole("button", {
      name: "Actions for Bob Rivera",
    });
    await expect(
      bobInfo.getByRole("button", { name: "Add Members" }),
    ).toHaveCount(0);
    await bobActions.click();
    await expect(aliceInfo.getByText("Make Group Admin")).toBeVisible();
    await aliceInfo.getByRole("heading", { name: "Members" }).click();
    await expect(aliceInfo.getByText("Make Group Admin")).toHaveCount(0);
    await bobActions.click();
    await aliceInfo.getByRole("button", { name: "Make Group Admin" }).click();
    await expect(
      bobInfo.getByRole("button", { name: "Add Members" }),
    ).toBeVisible();
    await expect(
      bob
        .locator("section")
        .getByText("Alice Chen made Bob Rivera an admin", { exact: true }),
    ).toBeVisible();

    await bobInfo.getByRole("button", { name: "Add Members" }).click();
    const add = bob.getByRole("dialog", { name: "Add members" });
    await add.getByRole("button", { name: "Phone or username" }).click();
    await add
      .getByRole("textbox", { name: "Phone number or username" })
      .fill("555-0105");
    await add.getByRole("button", { name: "Add member", exact: true }).click();
    await expect(group(elena)).toBeVisible();
    await expect(elena.getByRole("status")).toHaveText(
      "You were added to Engineering Team",
    );
    await group(elena).click();
    await expect(
      elena
        .locator("section")
        .getByText("Bob Rivera added Elena Brooks", { exact: true }),
    ).toBeVisible();

    await bobActions.click();
    await aliceInfo.getByRole("button", { name: "Dismiss as Admin" }).click();
    await expect(
      bobInfo.getByRole("button", { name: "Add Members" }),
    ).toHaveCount(0);
    await expect(
      bob
        .locator("section")
        .getByText("Alice Chen dismissed Bob Rivera as admin", {
          exact: true,
        }),
    ).toBeVisible();

    await aliceInfo
      .getByRole("button", { name: "Actions for Elena Brooks" })
      .click();
    await aliceInfo.getByRole("button", { name: "Remove from Group" }).click();
    await aliceInfo
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(group(elena)).toHaveCount(0);
    await expect(
      elena.getByRole("heading", { name: "Select a conversation" }),
    ).toBeVisible();
    await expect(elena.getByRole("status")).toHaveText(
      "You were removed from Engineering Team",
    );
  } finally {
    await bob.close();
    await elena.close();
  }
});

voiceTest(
  "three-way group call carries audio on every mesh link and survives leave and rejoin",
  async ({ page, browser }) => {
    voiceTest.setTimeout(90_000);
    const bob = await browser.newPage();
    const maya = await browser.newPage();
    const panel = (tab: Page) =>
      tab.getByRole("dialog", { name: "Group voice call", exact: true });
    const streams = (tab: Page) => tab.locator("main > audio[data-group-peer]");
    const readyStreams = (tab: Page) =>
      streams(tab).evaluateAll(
        (elements) =>
          elements.filter(
            (element) => (element as HTMLAudioElement).currentTime > 0.1,
          ).length,
      );
    let iceBeforeOffer = false;
    try {
      await page.routeWebSocket(/\/ws$/, (route) => {
        const server = route.connectToServer();
        let firstOffer: string | Buffer | undefined;
        let delivered = false;
        let fallback: ReturnType<typeof setTimeout> | undefined;
        server.onMessage((message) => {
          const frame = JSON.parse(message.toString());
          if (frame.type === "group_call:offer" && !delivered) {
            firstOffer = message;
            fallback = setTimeout(() => {
              if (firstOffer) route.send(firstOffer);
              firstOffer = undefined;
              delivered = true;
            }, 1200);
            return;
          }
          route.send(message);
          if (frame.type === "group_call:ice" && !delivered) {
            iceBeforeOffer = true;
            if (firstOffer) {
              clearTimeout(fallback);
              route.send(firstOffer);
              firstOffer = undefined;
              delivered = true;
            }
          }
        });
        route.onClose(() => {
          clearTimeout(fallback);
          server.close();
        });
      });
      // Use the demo phone identifiers so this test has a separate OTP budget.
      for (const [tab, identifier] of [
        [page, "+15550101"],
        [bob, "+15550102"],
        [maya, "+15550103"],
      ] as const) {
        await demoLogin(tab, identifier);
        await tab
          .getByRole("button", { name: "Engineering Team", exact: true })
          .click();
      }

      await page.getByTitle("Voice call", { exact: true }).click();
      await expect(
        panel(page).getByText("Waiting for others to join…"),
      ).toBeVisible();
      await bob
        .getByRole("dialog", { name: "Incoming group call" })
        .getByRole("button", { name: "Join" })
        .click();
      await maya
        .getByRole("dialog", { name: "Incoming group call" })
        .getByRole("button", { name: "Dismiss" })
        .click();
      await expect(
        maya.getByText("Group call in progress · 2 participants"),
      ).toBeVisible();
      await maya.getByRole("button", { name: "Join", exact: true }).click();

      for (const tab of [page, bob, maya]) {
        await expect(streams(tab)).toHaveCount(2, { timeout: 15000 });
        await expect.poll(() => readyStreams(tab), { timeout: 15000 }).toBe(2);
      }
      expect(iceBeforeOffer).toBe(true);

      await streams(maya).evaluateAll((elements) => {
        elements.forEach((element) => {
          (element as HTMLElement).dataset.dockedAudio = "same";
        });
      });
      await panel(maya).getByTitle("Minimize group call").click();
      const mini = maya.getByRole("region", { name: "Group call mini-bar" });
      await expect(mini.getByText(/3 participants/)).toBeVisible();
      await expect(maya.locator("audio[data-docked-audio=same]")).toHaveCount(
        2,
      );
      const dockedAt = await streams(maya)
        .first()
        .evaluate((element: HTMLAudioElement) => element.currentTime);
      await expect
        .poll(() =>
          streams(maya)
            .first()
            .evaluate((element: HTMLAudioElement) => element.currentTime),
        )
        .toBeGreaterThan(dockedAt + 0.1);
      await panel(bob).getByTitle("Mute group microphone").click();
      await expect(panel(page).getByLabel("Muted")).toBeVisible();
      await mini.getByTitle("Leave group call").click();

      await expect(streams(page)).toHaveCount(1);
      await expect(
        maya.getByText("Group call in progress · 2 participants"),
      ).toBeVisible();
      await maya.getByRole("button", { name: "Join", exact: true }).click();
      await expect.poll(() => readyStreams(maya), { timeout: 15000 }).toBe(2);
      await expect.poll(() => readyStreams(bob), { timeout: 15000 }).toBe(2);

      await maya.close();
      await expect(streams(bob)).toHaveCount(1);
      await panel(page).getByTitle("Leave group call").click();
      await expect(
        panel(bob).getByText("Waiting for others to join…"),
      ).toBeVisible();
      await panel(bob).getByTitle("Leave group call").click();
      await expect(
        page.locator("section").getByText("Group voice call", { exact: true }),
      ).toBeVisible();
      await page.getByTitle("Calls", { exact: true }).click();
      await expect(
        page.locator("aside").getByText(/Group voice call · 3 participants/),
      ).toBeVisible();
    } finally {
      await bob.close();
      await maya.close();
    }
  },
);

voiceTest(
  "direct video survives camera denial, toggles and docking",
  async ({ page, browser }) => {
    const bob = await browser.newPage();
    const stage = (tab: Page) =>
      tab.getByRole("dialog", { name: "Video call", exact: true });
    const videoPlaying = (tab: Page, name: string) =>
      tab
        .getByLabel(`${name} camera`, { exact: true })
        .evaluate(
          (video: HTMLVideoElement) =>
            video.videoWidth > 0 && video.currentTime > 0,
        );
    try {
      await trackCallMedia(page);
      await trackCallMedia(bob, true);
      await demoLogin(page, "+15550101");
      await demoLogin(bob, "+15550102");
      await page.getByRole("button", { name: /Bob Rivera/ }).click();
      await bob.getByRole("button", { name: /Alice Chen/ }).click();
      await page.getByTitle("Video call", { exact: true }).click();
      const invite = bob.getByRole("dialog", { name: "Incoming video call" });
      await expect(
        invite.getByRole("button", { name: "Audio only" }),
      ).toBeVisible();
      await invite.getByTitle("Accept call").click();
      await expect(
        bob.getByText("Camera unavailable — using audio only"),
      ).toBeVisible();
      await expect.poll(() => videoPlaying(bob, "Alice Chen")).toBe(true);
      await expect(stage(page).getByLabel("Bob Rivera camera")).toHaveCount(0);
      await stage(bob).getByTitle("Turn camera on").click();
      await expect.poll(() => videoPlaying(page, "Bob Rivera")).toBe(true);
      await stage(bob).getByTitle("Turn camera off").click();
      await expect(stage(page).getByLabel("Bob Rivera camera")).toHaveCount(0);
      await stage(bob).getByTitle("Turn camera on").click();
      await expect.poll(() => videoPlaying(page, "Bob Rivera")).toBe(true);

      await stage(page).getByTitle("Swap video views").click();
      await expect(stage(page).getByLabel("You camera")).toBeVisible();
      await stage(page).getByTitle("Minimize call").click();
      const dock = page.getByRole("region", { name: "Active call mini-bar" });
      await expect(dock.getByLabel("Bob Rivera camera")).toBeVisible();
      const audio = page.locator("main > audio").first();
      const audioTime = () =>
        audio.evaluate((element: HTMLAudioElement) => element.currentTime);
      const started = await audioTime();
      await expect.poll(audioTime).toBeGreaterThan(started + 0.1);
      await dock.getByTitle("Expand call").click();
      await expect.poll(() => videoPlaying(page, "Bob Rivera")).toBe(true);
      await stage(page).getByTitle("End call").click();
      for (const tab of [page, bob]) {
        await expect
          .poll(() => callTrackStates(tab))
          .toEqual(["audio:ended", "video:ended"]);
        await expect(stage(tab)).toHaveCount(0);
      }
      await expect(
        page
          .locator("section")
          .getByText("Outgoing video call", { exact: true }),
      ).toBeVisible();
    } finally {
      await bob.close();
    }
  },
);

voiceTest(
  "three-way video mesh plays every stream with one offer per link",
  async ({ page, browser }) => {
    voiceTest.setTimeout(180_000);
    const bob = await browser.newPage();
    const maya = await browser.newPage();
    const stage = (tab: Page) =>
      tab.getByRole("dialog", { name: "Group video call", exact: true });
    const videosReady = (tab: Page, count: number) =>
      expect
        .poll(
          () =>
            stage(tab)
              .locator("video")
              .evaluateAll(
                (elements) =>
                  elements.filter(
                    (element) =>
                      (element as HTMLVideoElement).videoWidth > 0 &&
                      (element as HTMLVideoElement).currentTime > 0,
                  ).length,
              ),
          { timeout: 20000 },
        )
        .toBe(count);
    const frames = new Map<Page, number>();
    try {
      for (const [tab, identifier] of [
        [page, "+15550101"],
        [bob, "+15550102"],
        [maya, "+15550103"],
      ] as const) {
        frames.set(tab, 0);
        tab.on("websocket", (ws) => {
          ws.on("framesent", ({ payload }) => {
            if (JSON.parse(payload.toString()).type === "call:offer")
              frames.set(tab, (frames.get(tab) ?? 0) + 1);
          });
        });
        await trackCallMedia(tab);
        await demoLogin(tab, identifier);
        await tab
          .getByRole("button", { name: "Engineering Team", exact: true })
          .click();
      }
      await page.getByTitle("Video call", { exact: true }).click();
      await expect(
        stage(page).getByText("Waiting for others to join…"),
      ).toBeVisible();
      const prompt = (tab: Page) =>
        tab.getByRole("dialog", { name: "Incoming group call" });
      await prompt(bob).getByRole("button", { name: "Join" }).click();
      await videosReady(page, 2);
      await prompt(maya).getByRole("button", { name: "Dismiss" }).click();
      await expect(
        maya.getByText("Group video call in progress · 2 participants"),
      ).toBeVisible();
      await maya.reload();
      await maya
        .getByRole("button", { name: "Engineering Team", exact: true })
        .click();
      await expect(
        maya.getByText("Group video call in progress · 2 participants"),
      ).toBeVisible();
      await maya.getByRole("button", { name: "Join", exact: true }).click();

      for (const tab of [page, bob, maya]) {
        await videosReady(tab, 3);
      }
      expect([...frames.values()]).toEqual([0, 1, 2]);
      await stage(bob).getByTitle("Turn group camera off").click();
      await expect(stage(page).getByLabel("Bob Rivera camera")).toHaveCount(0);
      await stage(bob).getByTitle("Turn group camera on").click();
      await expect(stage(maya).getByLabel("Bob Rivera camera")).toBeVisible();
      await stage(maya).getByTitle("Switch to spotlight").click();
      await expect(stage(maya).locator("video")).toHaveCount(3);

      await stage(maya).getByTitle("Minimize group call").click();
      await expect(
        maya
          .getByRole("region", { name: "Group call mini-bar" })
          .locator("video"),
      ).toBeVisible();
      await expect(maya.locator("main > audio[data-group-peer]")).toHaveCount(
        2,
      );
      await maya.getByRole("button", { name: "Return to Call" }).click();
      await stage(maya).getByTitle("Leave group call").click();
      await expect
        .poll(() => callTrackStates(maya))
        .toEqual(["audio:ended", "video:ended"]);
      await expect(stage(bob).locator("video")).toHaveCount(2);
      await stage(bob).getByTitle("Leave group call").click();
      await stage(page).getByTitle("Leave group call").click();
      await expect(
        page.locator("section").getByText("Group video call", { exact: true }),
      ).toBeVisible();
      await page.getByTitle("Calls", { exact: true }).click();
      await expect(
        page.locator("aside").getByText(/Group video call · 3 participants/),
      ).toBeVisible();
    } finally {
      await bob.close();
      await maya.close();
    }
  },
);

voiceTest(
  "production HTTP transport delivers encrypted chat, voice and video across backend workers",
  async ({ page, browser }) => {
    test.setTimeout(90_000);
    const bob = await browser.newPage();
    try {
      // Auth and history still hit the first process. Bob's realtime traffic
      // reaches a second uvicorn process, using only the common SQLite file.
      await bob.route("**/api/realtime/connections/**", async (route) => {
        const url = new URL(route.request().url());
        url.port = "8238";
        await route.fulfill({ response: await route.fetch({ url: url.href }) });
      });
      await trackCallMedia(page);
      await trackCallMedia(bob);
      await demoLogin(page, "alice");
      await demoLogin(bob, "bob");
      const all = [page, bob];
      await page.getByRole("button", { name: /^Bob Rivera/ }).click();
      await bob.getByRole("button", { name: /^Alice Chen/ }).click();
      const message = "Encrypted HTTP delivery across workers";
      const posted = page.waitForRequest((request) => {
        if (request.method() !== "POST" || !request.url().endsWith("/events"))
          return false;
        return request.postDataJSON()?.type === "message:send";
      });
      const composer = page.getByRole("textbox", {
        name: "Message",
        exact: true,
      });
      await composer.fill(message);
      await composer.press("Enter");
      const request = await posted;
      expect(request.postDataJSON().is_encrypted).toBe(true);
      expect(request.postData()).not.toContain(message);
      await expect(
        bob.locator("[data-message-id]").getByText(message),
      ).toBeVisible();

      for (const mode of ["Voice", "Video"]) {
        await page.getByTitle(`${mode} call`, { exact: true }).click();
        await bob
          .getByRole("dialog", { name: `Incoming ${mode.toLowerCase()} call` })
          .getByTitle("Accept call")
          .click();
        for (const tab of all) {
          const peer = tab === page ? "Bob Rivera" : "Alice Chen";
          if (mode === "Video") {
            await expect
              .poll(
                () =>
                  tab
                    .getByLabel(`${peer} camera`, { exact: true })
                    .evaluate(
                      (node: HTMLVideoElement) =>
                        node.videoWidth > 0 && node.currentTime > 0,
                    ),
                { timeout: 15000 },
              )
              .toBe(true);
          } else {
            await expect
              .poll(
                () =>
                  tab
                    .locator("main > audio")
                    .first()
                    .evaluate((node: HTMLAudioElement) => node.currentTime),
                { timeout: 15000 },
              )
              .toBeGreaterThan(0.1);
          }
        }
        await page.getByTitle("End call").click();
        await expect(bob.getByTitle("End call")).toHaveCount(0);
      }

      for (const tab of all) {
        await tab
          .getByRole("button", { name: "Engineering Team", exact: true })
          .click();
      }
      for (const mode of ["Voice", "Video"]) {
        await page.getByTitle(`${mode} call`, { exact: true }).click();
        await bob
          .getByRole("dialog", { name: /Incoming group/ })
          .getByRole("button", { name: /^Join/ })
          .click();
        for (const tab of all) {
          await expect
            .poll(
              () =>
                tab
                  .locator("audio[data-group-peer]")
                  .first()
                  .evaluate((node: HTMLAudioElement) => node.currentTime),
              { timeout: 15000 },
            )
            .toBeGreaterThan(0.1);
        }
        if (mode === "Video") {
          for (const tab of all) {
            await expect
              .poll(
                () =>
                  tab
                    .locator("video")
                    .evaluateAll(
                      (videos) =>
                        videos.filter(
                          (video) =>
                            video.videoWidth > 0 && video.currentTime > 0,
                        ).length,
                    ),
                { timeout: 15000 },
              )
              .toBeGreaterThan(1);
          }
        }
        await bob.getByTitle("Leave group call").click();
        await page.getByTitle("Leave group call").click();
        // The controls close immediately, but the leave acknowledgments and the
        // final call history event can arrive on a subsequent HTTP poll.
        for (const tab of all) {
          await expect(
            tab
              .locator("[data-message-id]")
              .getByText(`Group ${mode.toLowerCase()} call`, { exact: true })
              .last(),
          ).toBeVisible();
        }
      }
    } finally {
      await bob.close();
    }
  },
);
