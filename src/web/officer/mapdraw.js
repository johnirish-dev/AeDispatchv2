// Drawing pieces the cluster map and the dashboard's small map share: the pin, the ring at its foot,
// the outlines' path and the roads, rivers and coast. Sizes are given by the caller, in map units.

import { s } from "../shared/dom.js";

export const LEVEL_CLASS = ["dot--low", "dot--mod", "dot--elev", "dot--high"];

/** The pin is PIN.height head radii tall, and its round head is centred PIN.head radii above the tip. */
export const PIN = { height: 2.75, head: 1.75 };

export const pathOf = (rings) => rings.map((ring) => `M${ring.map(([x, y]) => `${x} ${y}`).join("L")}Z`).join("");

/** A smooth teardrop: its tip is at (x, y) and r is the radius of its round head. Returns the pin and the hole in its head. */
export function pinParts(cls, x, y, r, fill = null) {
  const c = y - PIN.head * r;
  const d = `M${x} ${y}C${x - 0.2 * r} ${y - 0.45 * r} ${x - r} ${y - 0.9 * r} ${x - r} ${c}A${r} ${r} 0 0 1 ${x + r} ${c}C${x + r} ${y - 0.9 * r} ${x + 0.2 * r} ${y - 0.45 * r} ${x} ${y}Z`;
  return [s("path", { class: `dot ${cls}`, d, fill }), s("circle", { class: "pin__hole", cx: x, cy: c, r: 0.4 * r })];
}

/** The ring round the foot of a pin (solid: confirmed cluster, dashed: possible), drawn flat like a target. */
export const footRing = (kind, x, y, rx) => s("ellipse", { class: `ring ring--${kind}`, cx: x, cy: y, rx, ry: rx * 0.45 });

/** Rivers, canals and the coast, then the roads (a wider grey line under a narrower white one). Widths are in pixels (css). */
export function basemapElements(outlines) {
  const lines = outlines.basemap?.lines ?? [];
  const polyline = (cls, l) => s("polyline", { class: cls, points: l.points.map(([x, y]) => `${x},${y}`).join(" ") });
  const of = (...kinds) => lines.filter((l) => kinds.includes(l.kind));
  return [
    ...of("river", "canal", "coast").map((l) => polyline(`base base--${l.kind}`, l)),
    ...of("road_secondary", "road_major").map((l) => polyline(`base base__case--${l.kind}`, l)),
    ...of("road_secondary", "road_major").map((l) => polyline(`base base--${l.kind}`, l)),
  ];
}
