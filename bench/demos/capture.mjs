/** Capture production webviews with a local host adapter. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT_MODULE_PATH || "playwright",
);
const root = fileURLToPath(new URL("../../", import.meta.url));
const output = path.join(root, "bench/demo-captures");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const baseUrl = `http://127.0.0.1:${process.env.DEMO_PORT ?? 9344}`;
const version = require("../../package.json").version;
const provenance = await (await fetch(baseUrl + "/manifest")).json();
const browser = await chromium.launch({
  ...(process.env.CHROME_EXECUTABLE
    ? { executablePath: process.env.CHROME_EXECUTABLE }
    : {}),
  headless: true,
  args: [
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
    "--enable-unsafe-swiftshader",
  ],
});
const viewport = { width: 1160, height: 800 };
const frameMs = 100;
const uiTheme = "emerald";
const scenes =
  process.argv.length > 2
    ? process.argv.slice(2)
    : ["multi-audio-workflow", "single-audio-workflow"];

async function captureScene(scene) {
  const single = scene === "single-audio-workflow";
  assert.ok(
    single || scene === "multi-audio-workflow",
    `Unknown scene: ${scene}`,
  );
  const dir = path.join(output, scene);
  await fs.mkdir(dir, { recursive: true });
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const bundles = single
    ? [
        "audioPreview.js",
        "stftWorker.js",
        "sequenceWorker.js",
        "essentia-wasm.web.wasm",
        "loudness.worklet.js",
      ]
    : ["comparison.js", "comparisonWorker.js", "loudness.worklet.js"];
  const bundleHashes = Object.fromEntries(
    await Promise.all(
      bundles.map(async (file) => [
        file,
        digest(await fs.readFile(path.join(root, "dist", file))),
      ]),
    ),
  );
  const audioSources = single ? provenance.slice(0, 1) : provenance;
  const frames = [];
  const locator = (selector) => page.locator(selector);
  const click = (selector) => locator(selector).click();
  const wait = (predicate, param) => page.waitForFunction(predicate, param);
  const settle = () => page.waitForTimeout(380);
  async function capture(
    key,
    title,
    caption,
    { count = 1, firstHold = frameMs, lastHold = frameMs, beforeFrame } = {},
  ) {
    console.log(`${scene}: ${key} (${count} frames)`);
    const started = performance.now();
    for (let i = 0; i < count; i++) {
      const remaining = started + i * frameMs - performance.now();
      if (remaining > 0) await page.waitForTimeout(remaining);
      if (beforeFrame) await beforeFrame(i, count);
      const id = `${String(frames.length).padStart(3, "0")}-${key}`;
      const state = await page.evaluate(() => {
        const visible = (selector) =>
          !!document.querySelector(selector)?.getClientRects().length;
        const text = (selector) =>
          document.querySelector(selector)?.textContent?.trim();
        const value = (selector) => document.querySelector(selector)?.value;
        return {
          pathname: location.pathname,
          pane: text("[role=tab][aria-selected=true]"),
          status: text("[data-status]"),
          theme: document.documentElement.dataset.earTheme,
          overlays: [
            "#settingsOverlay",
            "#transportPopover",
            ".curveCorrectionOverlay",
          ].filter(visible),
          comparePlaying:
            document.querySelector("[data-play]")?.dataset.playing,
          playing:
            document
              .querySelector(".js-transportPanelPlay")
              ?.getAttribute("aria-label") === "Pause",
          comparePosition: value("[data-time-input]"),
          seekProgress:
            document.querySelector(".progressFill")?.style.transform,
          tracks: [...document.querySelectorAll(".comparisonTrack")].map(
            (track) => ({
              name: track.querySelector(".comparisonTrack__name").textContent,
              muted:
                track
                  .querySelector("[data-action=mute]")
                  .getAttribute("aria-pressed") === "true",
              active:
                track
                  .querySelector("[data-action=active]")
                  .getAttribute("aria-pressed") === "true",
            }),
          ),
          loudness: [
            ...document.querySelectorAll(".loudnessComponent__metricValue"),
          ]
            .filter((el) => el.getClientRects().length)
            .map((el) => el.textContent),
          pitchReady:
            visible(".js-f0CanvasWrap canvas") &&
            document
              .querySelector(".js-f0Placeholder")
              ?.classList.contains("hidden"),
          eqStatus: text(".js-cc-status"),
          eqBypassed: document
            .querySelector(".js-he-bypass")
            ?.getAttribute("aria-pressed"),
          region: [
            ".js-editExport-regionStart",
            ".js-editExport-regionEnd",
          ].map(value),
          visibleCanvases: [...document.querySelectorAll("canvas")].filter(
            (el) => el.getBoundingClientRect().width > 20,
          ).length,
        };
      });
      assert.ok(state.visibleCanvases > 0, `No visible canvas at ${id}`);
      assert.equal(state.theme, uiTheme, `Wrong theme at ${id}`);
      if (key === "live" || key === "mute") {
        assert.ok(
          single ? state.playing : state.comparePlaying === "true",
          `Playback stopped at ${id}`,
        );
      }
      const screenshot = await page.screenshot({
        path: path.join(dir, id + ".png"),
      });
      const source =
        JSON.stringify({ bundleHashes, audioSources, ...state }, null, 2) +
        "\n";
      await fs.writeFile(path.join(dir, id + ".json"), source);
      frames.push({
        id,
        title,
        caption,
        image: id + ".png",
        image_sha256: digest(screenshot),
        source: id + ".json",
        source_sha256: digest(source),
        duration_ms: i === count - 1 ? lastHold : i === 0 ? firstHold : frameMs,
      });
    }
  }

  try {
    await page.goto(baseUrl + (single ? "/single" : "/"));
    await wait(
      (theme) => document.documentElement.dataset.earTheme === theme,
      uiTheme,
    );
    if (single) {
      await locator("#settingsFab:not([disabled])").waitFor();
      await click("#tabStft");
      await wait(() =>
        [...document.querySelectorAll("canvas")].some(
          (el) => el.width > 300 && el.getClientRects().length,
        ),
      );
      await click(".js-transportExpand");
      await click(".js-transportPanelPlay[aria-label=Play]");
      await locator(".js-transportPanelPlay[aria-label=Pause]").waitFor();
      await click(".js-transportClose");
      await settle();
      await capture(
        "stft",
        "Inspect the waveform and spectrogram",
        "Hybrid frequency scale is the default in v" + version,
        { count: 6, firstHold: 850, lastHold: 500 },
      );

      await click("#tabLiveSpec");
      const meter = locator(".js-toggleLevelMeter");
      if ((await meter.getAttribute("aria-pressed")) !== "true")
        await meter.click();
      await locator(".levelMeter__canvas").first().waitFor();
      await settle();
      await capture(
        "live",
        "Watch the signal live",
        "Pixel meters, spectrum, stereo field and phase correlation",
        { count: 13, lastHold: 350 },
      );

      await click(".js-transportExpand");
      await locator(".js-lm-bandCanvas").waitFor();
      await settle();
      await capture(
        "monitor",
        "Open the listening controls",
        "The Transport panel holds polar routing and five-band monitoring",
        { count: 7, lastHold: 500 },
      );
      await click(".js-he-profile");
      await locator(".curveCorrectionOverlay--open").waitFor();
      await click(".js-cc-import");
      await wait(() =>
        document.querySelector(".js-cc-status")?.textContent.includes("Import"),
      );
      await settle();
      const curve = await locator(".js-cc-canvas").boundingBox();
      await capture(
        "curve",
        "Inspect headphone correction",
        "An imported AutoEq HD650 preset in the full-canvas EQ editor",
        {
          count: 5,
          firstHold: 450,
          lastHold: 700,
          beforeFrame: (i, count) =>
            page.mouse.move(
              curve.x + curve.width * (0.22 + (0.37 * i) / (count - 1)),
              curve.y + curve.height * 0.35,
            ),
        },
      );
      await click(".js-cc-close");
      if (!(await locator(".js-he-bypass").isVisible()))
        await click(".js-transportExpand");
      assert.equal(
        await locator(".js-he-bypass").getAttribute("aria-pressed"),
        "false",
      );
      await click(".js-he-bypass");
      assert.equal(
        await locator(".js-he-bypass").getAttribute("aria-pressed"),
        "true",
      );
      await settle();
      await capture(
        "bypass",
        "A/B the correction",
        "Bypass changes what you hear, not the source analysis",
        { count: 6, lastHold: 450 },
      );
      await click(".js-transportClose");

      await click("#tabLoudness");
      await wait(() => {
        const status = [
          ...document.querySelectorAll(".js-loudnessStatus"),
        ].find((el) => el.parentElement.getClientRects().length);
        return (
          status?.textContent.trim() === "" &&
          /[\d.] LUFS/.test(
            status.parentElement.querySelector(".js-lufsI")?.textContent,
          ) &&
          [".js-f0Placeholder", ".js-onsetPlaceholder"].every((selector) =>
            status.parentElement
              .querySelector(selector)
              ?.classList.contains("hidden"),
          )
        );
      });
      await settle();
      await capture(
        "loudness",
        "Measure the full clip",
        "Integrated loudness, true peak, pitch, and onset curves",
        { count: 7, lastHold: 800 },
      );

      await meter.click();
      await click("#tabEdit");
      const trim = locator(".js-editExport-trimCanvas");
      await trim.waitFor();
      await locator(".js-editExport-filename").fill("Reference-excerpt");
      await locator(".js-editExport-filename").press("Tab");
      await settle();
      await capture(
        "edit",
        "Open Edit & Export",
        "Set the signal path on the left and prepare the region on the right",
        { lastHold: 700 },
      );
      const box = await trim.boundingBox();
      await page.mouse.move(box.x + 9, box.y + box.height * 0.72);
      await page.mouse.down();
      await capture(
        "trim-drag",
        "Trim the export region",
        "Drag the in-point along the dot-matrix trim bar",
        {
          count: 9,
          beforeFrame: (i, count) =>
            page.mouse.move(
              box.x + 9 + ((box.width * 0.29 - 9) * (i + 1)) / count,
              box.y + box.height * 0.72,
            ),
        },
      );
      await page.mouse.up();
      assert.ok(
        Number(await locator(".js-editExport-regionStart").inputValue()) > 0,
      );
      const filter = locator(".js-editExport-filterCanvas");
      const filterBox = await filter.boundingBox();
      await filter.click({ position: { x: 65, y: 9 } });
      await filter.click({ position: { x: filterBox.width - 50, y: 9 } });
      assert.ok(await locator(".js-editExport-enableHpf").isChecked());
      assert.ok(await locator(".js-editExport-enableLpf").isChecked());
      await settle();
      await capture(
        "trim",
        "Trim and filter the export",
        "Drag the region handle and set the high- and low-pass filters",
        { lastHold: 900 },
      );

      await click(".js-openSettings");
      await click('.js-settingsNav[data-section="appearance"]');
      assert.equal(
        await locator(`.js-themeCard[data-theme-id="${uiTheme}"]`).getAttribute(
          "aria-checked",
        ),
        "true",
      );
      await settle();
      await capture(
        "theme",
        "Mineral Emerald",
        "The green studio palette selected in Settings > Color Theme",
        { lastHold: 1600 },
      );
    } else {
      await wait(() =>
        document
          .querySelector("[data-status]")
          ?.textContent.includes("4 / 8 audio files"),
      );
      await click(".js-openSettings");
      // Frame four plots and put the audible harmonics above the display floor.
      for (const [field, value] of Object.entries({
        height: 130,
        dbLow: -68,
        maxHz: 8000,
      })) {
        const input = locator(`[data-compare-setting=${field}]`);
        await input.fill(String(value));
        await input.press("Tab");
      }
      await click(".js-settingsClose");
      const stft = locator("canvas[data-stft]").first();
      await stft.waitFor();
      assert.equal(await locator("canvas[data-stft]").count(), 4);
      await settle();
      await capture(
        "stft",
        "Four mixes. One timeline.",
        "Compare the same passage across four versions of the demo signal",
        { lastHold: 1000 },
      );

      const box = await stft.boundingBox();
      await page.mouse.move(
        box.x + box.width * 0.22,
        box.y + box.height * 0.22,
      );
      await page.mouse.down();
      await capture(
        "drag",
        "Zoom every spectrogram together",
        "Drag over a time and frequency region once",
        {
          count: 12,
          beforeFrame: (i, count) =>
            page.mouse.move(
              box.x + box.width * (0.22 + (0.41 * (i + 1)) / count),
              box.y + box.height * (0.22 + (0.57 * (i + 1)) / count),
            ),
        },
      );
      await page.mouse.up();
      await settle();
      await capture(
        "zoom",
        "Inspect the same detail",
        "The time and frequency axes stay linked",
        { lastHold: 950 },
      );
      await stft.dblclick();

      await click("[data-pane=live]");
      await click(".js-openSettings");
      await click('[data-compare-nav="view"]');
      const waveSetting = locator("[data-compare-setting=waveformVisible]");
      if (await waveSetting.isChecked()) {
        await locator(
          "label:has([data-compare-setting=waveformVisible])",
        ).click();
      }
      assert.equal(await waveSetting.isChecked(), false);
      await click(".js-settingsClose");
      for (const id of ["track-2", "track-3", "track-4"]) {
        const track = locator(`.comparisonTrack[data-track-id="${id}"]`);
        const mute = track.locator("[data-action=mute]");
        if ((await mute.getAttribute("aria-pressed")) === "true") {
          await track.hover();
          await mute.click();
        }
      }
      assert.equal(
        await locator(
          '.comparisonTrack [data-action=mute][aria-pressed="false"]',
        ).count(),
        4,
      );
      await click("[data-play]");
      await wait(
        () =>
          document.querySelector("[data-play]")?.dataset.playing === "true" &&
          Number(document.getElementById("root").dataset.liveTime) > 0.2,
      );
      await capture(
        "live",
        "Layer the live measurements",
        "Compare spectra, stereo fields, and phase across all four mixes",
        { count: 21, lastHold: 450 },
      );

      const reference = locator('.comparisonTrack[data-track-id="track-1"]');
      await reference.hover();
      await reference.locator("[data-action=mute]").click();
      assert.equal(
        await reference
          .locator("[data-action=mute]")
          .getAttribute("aria-pressed"),
        "true",
      );
      assert.equal(
        await reference
          .locator("[data-action=active]")
          .getAttribute("aria-pressed"),
        "true",
      );
      await capture(
        "mute",
        "Mute the reference, keep its analysis",
        "Playback mute is independent of participation in comparison",
        { count: 15, lastHold: 500 },
      );

      await click("[data-play]");
      await click("[data-pane=edit]");
      const mixTrim = locator(".js-compareExport-trimCanvas");
      await mixTrim.waitFor();
      await settle();
      await capture(
        "export",
        "Prepare a comparison mix",
        "Edit & Export uses active, unmuted tracks for the WAV mix",
        { lastHold: 700 },
      );
      const mixBox = await mixTrim.boundingBox();
      await page.mouse.move(
        mixBox.x + mixBox.width - 8,
        mixBox.y + mixBox.height * 0.7,
      );
      await page.mouse.down();
      await capture(
        "mix-trim",
        "Trim the mix",
        "The reference remains muted and the region is shared",
        {
          count: 5,
          lastHold: 1550,
          beforeFrame: (i, count) =>
            page.mouse.move(
              mixBox.x +
                mixBox.width -
                8 -
                (mixBox.width * 0.24 * (i + 1)) / count,
              mixBox.y + mixBox.height * 0.7,
            ),
        },
      );
      await page.mouse.up();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(
      await page.evaluate(() => window.demoHostErrors ?? []),
      [],
    );
    const storyboard = {
      version: 1,
      expected_frames: 56,
      canvas: [1040, 837],
      footer: `EAR Audio Preview ${version}  /  Production webview  /  Silent GIF`,
      frames,
    };
    assert.equal(frames.length, storyboard.expected_frames);
    await fs.writeFile(
      path.join(dir, "storyboard.json"),
      JSON.stringify(storyboard, null, 2) + "\n",
    );
    return {
      scene,
      frames: frames.length,
      uiTheme,
      motionFrameMs: frameMs,
      bundleHashes,
      browserErrors: errors,
      audioSources,
    };
  } finally {
    await page.close();
  }
}

try {
  const results = [];
  for (const scene of scenes) results.push(await captureScene(scene));
  await fs.writeFile(
    path.join(output, "capture-report.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
} finally {
  await browser.close();
}
