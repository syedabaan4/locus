/**
 * One day with Loco: what happens in the README demo, in order. `run(ms)` lets time pass and films
 * it; everything else happens at once. The last frame is the first one again, so the GIF loops.
 */
/** Full stops, in a light tint of each state's colour so they show against its sky. */
const COLORS = { focus: "#a0e3bf", drift: "#ffa794", gold: "#ffe08f", rest: "#8fd6fb", night: "#44d89f", pearl: "#dce2f2" };
const PILL = "#root > div > div";

export async function film({ stage, run, click, drag, moveTo, type, press, mark }) {
  // ── Dawn. Loco is the sun, then he isn't ──
  mark("title");
  await run(900);
  await stage.to({ blink: 1 }, 80);
  await stage.to({ blink: 0 }, 120, "out", 120);
  await run(360);
  await stage.to({ pitch: 0.42, lookY: -3 }, 320, "inOut");
  await run(480);
  await stage.to({ sy: 0.8, sx: 1.13, locoY: 484, pitch: 0.15 }, 260, "inOut");
  await run(300);
  mark("leap");
  await stage.leapToPill(1000);
  await stage.to({ pitch: 0, lookY: 0 }, 300);
  await stage.to({ tagline: 0 }, 160);
  await run(160);
  await stage.above(true);
  await stage.scatter();
  await stage.to({ scale: 3.3 }, 1000, "inOut");
  await stage.camera({ zoom: 1.12, panY: -14 }, 1000, "inOut");
  await run(400);
  await stage.hover(true);
  await run(440);
  mark("landed");
  await run(320);

  // ── One click ──
  await stage.say("One click and you’re focusing", { dot: COLORS.focus });
  await stage.to({ cursor: 1, curX: 820, curY: 420 }, 200);
  await run(420);
  await click("pill", '[aria-label="Start focus"]', null, 620);
  await stage.sky("focus", 1100, { glowX: 430, glowY: 540, glowR: 0.74 });
  // Off the buttons, which now take the place of the one just clicked
  await run(240);
  await moveTo({ x: 850, y: 178 }, 420);
  await run(590);
  mark("focus");

  // ── The morning goes by ──
  await stage.hover(false);
  await moveTo({ x: 1010, y: 600 }, 520);
  await stage.to({ cursor: 0 }, 200);
  await stage.say("Loco keeps you company", { dot: COLORS.focus });
  await run(500);
  await stage.lapse({ remainingSec: 702, elapsedSec: 798 }, 1700);
  await run(1900);
  mark("company");

  // ── A distraction ──
  await stage.say("It notices when you drift", { dot: COLORS.drift });
  await stage.to({ video: 1 }, 520, "outQuint");
  await stage.to({ videoT: 3.2 }, 3200, "linear");
  await run(480);
  await stage.timer({ currentAppClassification: "distracting", currentAppName: "YouTube" });
  await stage.sky("drift", 900, { glowX: 640, glowY: 530 });
  await run(1900);
  mark("drift");
  await stage.to({ video: 0 }, 420, "in");
  await run(260);
  await stage.timer({ currentAppClassification: "focused", currentAppName: "VS Code" });
  await stage.sky("focus", 1000, { glowX: 790, glowY: 535, glowR: 0.74 });

  // ── A stray thought ──
  await stage.say("Save a thought without stopping", { dot: COLORS.focus });
  await run(500);
  await stage.to({ keys: 1 }, 420);
  await run(480);
  await stage.to({ keyDown: 1 }, 60);
  await run(80);
  await stage.capture();
  await run(160);
  await stage.to({ keyDown: 0 }, 140);
  await run(240);
  await type("Book the train for Friday", 56);
  await run(240);
  mark("thought");
  await press("Enter");
  await stage.to({ keys: 0 }, 260, "in");
  await stage.addThought("Book the train for Friday");
  await run(1300);
  mark("saved");

  // ── Overtime ──
  await stage.hush();
  await stage.lapse({ remainingSec: 1, elapsedSec: 1499 }, 1100);
  await run(1300);
  await stage.timer({ phase: "overtimeFocus", remainingSec: 0, overtimeSec: 0 });
  await stage.sky("gold", 1100, { glowX: 880, glowY: 548, glowR: 0.8 });
  await stage.say("Past zero, it keeps counting", { dot: COLORS.gold });
  await run(1500);
  await stage.lapse({ overtimeSec: 194 }, 1100, "inOut");
  await run(1150);
  mark("overtime");

  // ── Break ──
  await stage.to({ cursor: 1 }, 160);
  await moveTo({ x: 700, y: 330 }, 1);
  await stage.hover(true);
  await run(360);
  await click("pill", '[aria-label="Take break now"]', null, 480);
  await stage.say("Then it sums up the session", { dot: COLORS.rest });
  await stage.sky("rest", 1100, { glowX: 930, glowY: 575, glowR: 0.78 });
  await moveTo({ x: 1010, y: 560 }, 600);
  await run(2100);
  mark("finish");

  // ── The panel ──
  await stage.hush();
  await stage.to({ scale: 1.12, deskX: 838 }, 900, "inOut");
  await run(980);
  await moveTo(await stage.locate("pill", PILL), 420);
  await stage.press();
  await stage.popover(true);
  await stage.say("Everything else\nis one click down", { x: 72, y: 206, align: "left", size: 54, dot: COLORS.rest });
  await run(1150);
  mark("panel");
  await click("popover", "button", "Locked in", 560);
  await stage.timer({ showFeelPrompt: false });
  await run(500);
  await click("popover", '[role="tab"]', "Tasks", 420);
  await run(420);
  await click("popover", '[aria-label="Task list"] button', "Backlog", 460);
  await stage.say("Your thought\nis waiting there", { x: 72, y: 206, align: "left", size: 54, dot: COLORS.rest });
  await run(1300);
  mark("backlog");
  await stage.say("Drag tasks\ninto order", { x: 72, y: 206, align: "left", size: 54, dot: COLORS.rest });
  await drag("popover", "li[data-task-id]", "Benchmark", "Book the train", 560);
  await run(900);
  mark("order");

  // ── The dashboard, by night ──
  await stage.popover(false);
  await stage.hover(false);
  await stage.hush();
  await stage.to({ cursor: 0 }, 160);
  await stage.sky("night", 1100, { zoom: 1, panY: 0, glowX: 620, glowY: 610, glowR: 0.8, stars: 1, lamp: 1 });
  await stage.to({ scale: 1.12, deskX: 600 }, 800, "inOut");
  await run(560);
  await stage.to({ win: 1, winY: 900, winTilt: 52, winS: 0.8 }, 1);
  await stage.say("See where the day went", { y: 66, size: 44, dot: COLORS.night });
  await run(80);
  await stage.to({ winY: 142, winTilt: 0, winS: 0.92 }, 1000, "outQuint");
  await run(1700);
  mark("daily");
  await stage.to({ cursor: 1, curX: 640, curY: 520 }, 160);
  await click("dashboard", '[data-sidebar="menu-button"]', "Monthly", 560);
  await stage.say("See how the month adds up", { y: 66, size: 44, dot: COLORS.night });
  await run(1500);
  mark("monthly");
  await click("dashboard", '[data-sidebar="menu-button"]', "Patterns", 300);
  await stage.say("Learn when you focus best", { y: 66, size: 44, dot: COLORS.night });
  await run(420);
  await stage.scrollTo("dashboard", 470);
  await run(2000);
  mark("patterns");

  // ── The phone ──
  await stage.hush();
  await stage.to({ cursor: 0 }, 160);
  await stage.to({ winY: 900, winTilt: -30 }, 620, "in");
  await stage.timer({ phase: "idle", kind: "focus", roundIndex: 3, elapsedSec: 0, remainingSec: 1500, overtimeSec: 0, showFeelPrompt: false, breakComplete: false });
  await run(420);
  await stage.hover(true);
  await stage.to({ phone: 1 }, 900, "outQuint");
  await stage.to({ scale: 1.6, deskX: 330 }, 800, "inOut");
  await run(480);
  await stage.to({ win: 0 }, 1);
  await stage.say("Start on your phone,\nyour computer follows", { x: 72, y: 236, align: "left", size: 50, dot: COLORS.pearl });
  await run(260);
  await stage.leapToPhone(820);
  await run(120);
  await stage.hover(false);
  await run(1100);
  mark("phone");
  const start = await stage.phoneButton();
  await stage.to({ touchX: start.x, touchY: start.y }, 1);
  await stage.to({ touch: 1 }, 180);
  await run(200);
  await stage.to({ press: 1 }, 80);
  await run(100);
  await stage.phoneStart();
  await stage.signal(start, 560);
  await stage.to({ press: 0 }, 120);
  await stage.to({ touch: 0 }, 220);
  await run(560);
  await stage.timer({ phase: "runningFocus", kind: "focus" });
  await run(1800);
  mark("together");

  // ── Home ──
  await stage.hush();
  await stage.leapHome(1150);
  await stage.to({ phone: 0 }, 700, "in", 120);
  await stage.sky("dawn", 1200, {}, { x: 600, y: 524 });
  await stage.to({ scale: 1.25, deskX: 600 }, 1000, "inOut");
  await stage.timer({ phase: "idle", kind: "focus", roundIndex: 2, elapsedSec: 0, remainingSec: 1500 });
  await run(900);
  await stage.above(false);
  await stage.gather();
  await run(700);
  await stage.to({ tagline: 1 }, 300);
  await run(500);
  mark("home");
}
