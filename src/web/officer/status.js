// The status an officer sets on a confirmed action: Not started, In progress or Done.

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
  select.value = row.status?.status ?? "not_started";
  select.addEventListener("change", async () => {
    try {
      await post(`/api/officer/actions/${row.itemId}/status`, { status: select.value });
      say("success", t.saved);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      say("error", err.message);
    }
    reload();
  });
  return select;
}
