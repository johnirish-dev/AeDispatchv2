import { ApiError, get, post, setSignInPage } from "../shared/api.js";
import { announce, h, s } from "../shared/dom.js";
import { markSignedIn } from "../shared/loadingScreen.js";
import { icon } from "../shared/icons.js";
import { brandLink } from "../shared/shell.js";
import { strings } from "../shared/strings.js";

const t = strings.officer.login;

// A 401 here means "wrong password", not "go to the login page".
setSignInPage(null);

const username = h("input", { class: "input", id: "username", name: "username", autocomplete: "username", required: true });
const password = h("input", { class: "input input--toggle", id: "password", name: "password", type: "password", autocomplete: "current-password", required: true });
// An eye shows or hides the password: an open eye to show it, a crossed eye to hide it again.
const reveal = h(
  "button",
  {
    class: "reveal",
    type: "button",
    "aria-pressed": "false",
    "aria-controls": "password",
    "aria-label": t.showPassword,
    title: t.showPassword,
    onclick: () => {
      const showing = password.type === "text";
      password.type = showing ? "password" : "text";
      reveal.replaceChildren(icon(showing ? "eye" : "eyeOff"));
      const label = showing ? t.showPassword : t.hidePassword;
      reveal.setAttribute("aria-label", label);
      reveal.title = label;
      reveal.setAttribute("aria-pressed", String(!showing));
    },
  },
  icon("eye"),
);
const error = h("p", { class: "banner banner--error", role: "alert", hidden: true });
// typing again clears the red border
for (const field of [username, password]) field.addEventListener("input", () => field.removeAttribute("aria-invalid"));
const submit = h("button", { class: "btn btn--primary btn--block", type: "submit" }, t.submit);

const form = h(
  "form",
  {
    novalidate: true,
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      for (const field of [username, password]) field.removeAttribute("aria-invalid");
      submit.disabled = true;
      submit.classList.add("is-busy");
      submit.textContent = t.busy;
      try {
        await post("/api/auth/login", { username: username.value.trim(), password: password.value });
        markSignedIn();
        window.location.assign("/officer/");
      } catch (err) {
        error.textContent = err instanceof ApiError && err.status === 401 ? t.wrong : err.message;
        error.hidden = false;
        // a wrong password marks both fields: the server does not say which one was wrong
        if (err instanceof ApiError && err.status === 401) for (const field of [username, password]) field.setAttribute("aria-invalid", "true");
        form.classList.remove("shake");
        void form.offsetWidth; // restart the animation if the password is wrong twice in a row
        form.classList.add("shake");
        announce(error.textContent, { assertive: true });
        submit.disabled = false;
        submit.classList.remove("is-busy");
        submit.textContent = t.submit;
        password.select();
      }
    },
  },
  h("div", { class: "field" }, h("label", { class: "field__label", for: "username" }, t.username), h("div", { class: "field__control" }, icon("user"), username)),
  h("div", { class: "field" }, h("label", { class: "field__label", for: "password" }, t.password), h("div", { class: "field__control" }, icon("lock"), password, reveal)),
  error,
  submit,
);

// The week the app works in runs Sunday to Saturday. The ruler is worked out here from today's date; it states no week number.
const dayName = new Intl.DateTimeFormat("en-PH", { weekday: "short" });
const dayMonth = new Intl.DateTimeFormat("en-PH", { day: "numeric", month: "short" });
const weekRuler = () => {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay());
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const cells = days.map((day, i) => {
    const state = i < today.getDay() ? " is-past" : i === today.getDay() ? " is-today" : "";
    return h(
      "li",
      { class: `ruler__day${state}`, ...(i === today.getDay() ? { "aria-current": "date" } : {}) },
      h("span", { class: "ruler__name" }, dayName.format(day)),
      h("span", { class: "ruler__date" }, String(day.getDate())),
      i === today.getDay() ? h("span", { class: "ruler__today" }, t.today) : null,
    );
  });
  return h(
    "div",
    { class: "ruler" },
    h(
      "div",
      { class: "ruler__head" },
      h("p", { class: "ruler__label" }, t.thisWeek),
      h("p", { class: "ruler__range" }, `${dayMonth.format(days[0])} to ${dayMonth.format(days[6])}, ${days[6].getFullYear()}`),
    ),
    h("ol", { class: "ruler__days", "aria-label": t.thisWeek }, ...cells),
  );
};

// Three layered cards beside the headline: a ranked list at the back, a week strip and a trend line in front. They have no
// words or numbers, so they show the shape of the screens without implying any data.
const cardFill = "#1b6b44";
const ink = (opacity) => ({ fill: "#fff", "fill-opacity": opacity });
const card = (x, y, width, height) => s("rect", { x, y, width, height, rx: 14, fill: cardFill, stroke: "#fff", "stroke-opacity": 0.32, "stroke-width": 1.5 });
const titleBar = (x, y, width) => s("rect", { x, y, width, height: 7, rx: 3.5, ...ink(0.55) });
const layeredCards = () => {
  const rows = [100, 78, 58].map((width, i) => {
    const y = 62 + i * 26;
    const top = i === 0;
    const stroke = { stroke: "#fff", "stroke-opacity": top ? 0.95 : 0.4, "stroke-width": 1.5 };
    return s(
      "g",
      {},
      top ? s("rect", { x: 78, y: y - 12, width: 212, height: 24, rx: 8, ...ink(0.16) }) : null,
      s("circle", { cx: 92, cy: y, r: 5, fill: "none", ...stroke }),
      s("rect", { x: 106, y: y - 4, width, height: 8, rx: 4, ...ink(top ? 0.95 : 0.4) }),
      s("rect", { x: 254, y: y - 6, width: 30, height: 12, rx: 6, fill: top ? "#fff" : "none", ...stroke }),
    );
  });
  const week = Array.from({ length: 7 }, (_, i) => {
    const today = i === 5;
    return s("rect", { x: 12 + i * 19, y: today ? 170 : 176, width: 16, height: today ? 46 : 40, rx: 5, fill: today ? "#fff" : "none", stroke: "#fff", "stroke-opacity": today ? 1 : i < 5 ? 0.22 : 0.45, "stroke-width": 1.4 });
  });
  return s(
    "svg",
    { class: "login__art", viewBox: "0 0 300 240", "aria-hidden": "true", focusable: "false" },
    card(70, 0, 230, 160),
    titleBar(92, 16, 56),
    titleBar(254, 16, 30),
    s("line", { x1: 70, y1: 38, x2: 300, y2: 38, stroke: "#fff", "stroke-opacity": 0.25, "stroke-width": 1.5 }),
    ...rows,
    card(0, 140, 168, 90),
    titleBar(14, 154, 46),
    ...week,
    card(148, 150, 150, 88),
    titleBar(162, 164, 40),
    s("line", { x1: 162, y1: 226, x2: 284, y2: 226, stroke: "#fff", "stroke-opacity": 0.25, "stroke-width": 1.5 }),
    s("polyline", { points: "162,216 190,208 214,212 240,194 266,184 284,176", fill: "none", stroke: "#fff", "stroke-width": 2.4, "stroke-linecap": "round", "stroke-linejoin": "round" }),
    s("circle", { cx: 284, cy: 176, r: 4, fill: "#fff" }),
  );
};

// the logo sits at the top left of the form side; the green panel holds the words and the dates
document.getElementById("login-logo").append(brandLink({ href: "/officer/login.html" }));
document.getElementById("login-brand").append(
  h(
    "div",
    { class: "login__intro" },
    h("div", { class: "login__lead" }, h("div", { class: "login__words" }, h("p", { class: "login__tagline" }, t.tagline), h("p", { class: "login__slogan" }, strings.common.slogan)), layeredCards()),
    weekRuler(),
  ),
);
document.getElementById("main").append(
  h("h1", {}, t.title),
  h("p", { class: "login__welcome" }, t.welcome),
  form,
);
username.focus();


// Already signed in: go straight to the overview.
get("/api/auth/me").then(() => window.location.assign("/officer/")).catch(() => {});
