// The loading screen: the pieces of the AeDispatch logo glide together, then its three signal arcs light up one after the other, with
// the slogan fading in underneath.
// It covers the page only when loading takes too long (after SLOW_MS), so a quick page never flashes it. A page calls
// startLoadingScreen() when it begins to load; the screen goes away when the page draws its content (reveal) or its error
// (showState), which both call stopLoadingScreen(). Only for the first load of a page, not for later redraws.

import { strings } from "./strings.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const SLOW_MS = 600;
const FADE_MS = 200;
const MIN_MS = 2600; // right after signing in: long enough for the whole opening (pieces, slogan, all three arcs) to play
const SLOW_HOLD_MS = 1500; // when it shows because a page is slow: the pieces and the slogan still finish
const KEY = "ae-signed-in";

let timer = 0;
let screen = null;
let shownAt = 0;
let holdMs = 0; // how long the screen must stay once shown, so its opening is never cut off

function svg(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  el.append(...children);
  return el;
}

// the same drawing as /shared/logo.svg, built here so its parts can move
function logo() {
  const plane = svg(
    "g",
    { class: "ls__plane", fill: "#2c5073", stroke: "#fff", "stroke-width": 16, "stroke-linejoin": "miter" },
    svg("polygon", { class: "ls__part", points: "214,622 1018,795 1046,771 1158,771 686,935 556,935" }),
    svg("polygon", { class: "ls__part", points: "1222,770 648,972 503,1092 945,1055 1140,855" }),
    svg("polygon", { class: "ls__part", points: "1150,872 1172,905 1047,1240 930,1100" }),
    svg("polygon", { class: "ls__part", points: "1184,885 1242,992 1178,948" }),
    svg("polygon", { class: "ls__part", points: "557,1108 918,1074 820,1277" }),
    svg("polygon", { class: "ls__part", points: "503,1100 765,1273 473,1366" }),
  );
  const arc = (d, stroke, width, n) => svg("path", { class: `ls__arc ls__arc--${n}`, d, stroke, "stroke-width": width, fill: "none", "stroke-linecap": "butt" });
  const arcs = svg(
    "g",
    { class: "ls__arcs" },
    arc("M1320 785 A264 264 0 0 1 1320 1115", "#f39c2f", 52, 1),
    arc("M1412 697 A345 345 0 0 1 1412 1203", "#36a38a", 66, 2),
    arc("M1510 603 A440 440 0 0 1 1510 1297", "#36a38a", 76, 3),
  );
  return svg("svg", { class: "ls__logo", viewBox: "120 460 1700 1000", "aria-hidden": "true", focusable: "false" }, plane, arcs);
}

function show() {
  screen = document.createElement("div");
  screen.className = "ls";
  screen.setAttribute("role", "status");
  const label = document.createElement("span");
  label.className = "sr-only";
  label.textContent = strings.common.loading;
  const slogan = document.createElement("p");
  slogan.className = "ls__slogan";
  slogan.textContent = strings.common.slogan;
  screen.append(logo(), slogan, label);
  document.body.append(screen);
  shownAt = Date.now();
}

/** Called by the sign-in page once the password is accepted: the next page shows the loading screen at once, for a moment. */
export function markSignedIn() {
  try {
    sessionStorage.setItem(KEY, "1");
  } catch {
    // private mode: the screen then shows only when loading is slow
  }
}

function justSignedIn() {
  try {
    const yes = sessionStorage.getItem(KEY) === "1";
    sessionStorage.removeItem(KEY);
    return yes;
  } catch {
    return false;
  }
}

export function startLoadingScreen() {
  if (timer || screen) return;
  if (justSignedIn()) {
    holdMs = MIN_MS;
    show();
  } else {
    holdMs = SLOW_HOLD_MS;
    timer = window.setTimeout(show, SLOW_MS);
  }
}

export function stopLoadingScreen() {
  window.clearTimeout(timer);
  timer = 0;
  if (!screen) return;
  const old = screen;
  screen = null;
  const wait = Math.max(0, holdMs - (Date.now() - shownAt));
  window.setTimeout(() => {
    old.classList.add("ls--out");
    window.setTimeout(() => old.remove(), FADE_MS);
  }, wait);
}
