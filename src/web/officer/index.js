// The officer overview. For now only the shell and the page title: the ranking,
// the queue and the map are added in later stages.

import { h } from "../shared/dom.js";
import { mountShell } from "../shared/shell.js";
import { strings } from "../shared/strings.js";

const t = strings.officer;

document.getElementById("main").append(h("h1", {}, t.overview.title), h("p", { class: "empty" }, t.placeholder.built));

mountShell({ active: "overview" });
