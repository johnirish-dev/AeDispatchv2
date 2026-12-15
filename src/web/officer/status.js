// The status an officer sets on a confirmed action: Not started, In progress or Done. It is saved
// with a button: a closed list changes on each arrow key, and passing a value is not choosing it.

import { ApiError, post } from "../shared/api.js";
import { h } from "../shared/dom.js";
import { strings } from "../shared/strings.js";

const t = strings.officer.detail;

export function statusSelect(row, say, reload) {
  const select = h(
    "select",
    { class: "select status-select", "aria-label": t.statusLabel(row.name) },
    ...Object.entries(t.statuses).map(([value, label]) => h("option", { value }, label)),
  );
  const held = row.status?.status ?? "not_started";
  select.value = held;
  const save = h("button", { class: "btn", type: "button", disabled: true, "aria-label": t.saveStatusLabel(row.name) }, t.saveStatus);
  select.addEventListener("change", () => (save.disabled = select.value === held));
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await post(`/api/officer/actions/${row.itemId}/status`, { status: select.value });
      say("success", t.saved);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      say("error", err.message);
    }
    reload();
  });
  return h("div", { class: "status-control" }, select, save);
}
