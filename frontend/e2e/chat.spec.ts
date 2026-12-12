import { test, expect, type Page } from "@playwright/test";

async function demoLogin(page: Page, identifier: string) {
  await page.goto("/");
  if (identifier.startsWith("+")) {
    await page.getByPlaceholder("+14155550123 or alice").fill(identifier);
    await page.getByText("Send code").click();
  } else {
    await page.getByText("Quick Demo Accounts").click();
    await page
      .getByRole("button", { name: new RegExp("@" + identifier) })
      .click();
  }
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
      await other.routeWebSocket(/\/ws\?/, (route) => {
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

test("add a contact by formatted phone immediately and show it as saved", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByPlaceholder("+14155550123 or alice").fill("lookup_browser");
  await page.getByText("Send code").click();
  await page.getByLabel("Verification code").fill("123456");
  await page.getByText("Verify code").click();
  await page.getByLabel("Display name").fill("Lookup Tester");
  await page.getByText("Finish setup").click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();

  await page.getByTitle("Add contact").click();
  const dialog = page.getByRole("dialog", { name: "Add contact" });
  await dialog.getByLabel("Nickname").fill("Bobby");
  const lookup = dialog.getByLabel("Phone or username");
  await lookup.fill("+1 (555) 010-2");
  await lookup.press("Enter");
  await expect(dialog).toHaveCount(0);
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
      await page.routeWebSocket(/\/ws\?/, (route) => {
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
