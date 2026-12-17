// Whether the pages show the SYNTHETIC label (the banner on every officer page, the label inside the
// cluster map, and the warning line on the notice). Decided by the project owner on 2026-12-16: hidden on
// screen. This only changes what is drawn: the database still records SYNTHETIC or REAL, never scores REAL
// cases with the SYNTHETIC model, and the API still sends the label. Set to true to show the labels again.
export const SHOW_SYNTHETIC_LABEL = false;

/** The data label as the pages should treat it: the real one, or null where the label is hidden. */
export const shownLabel = (label) => (SHOW_SYNTHETIC_LABEL ? label : null);
