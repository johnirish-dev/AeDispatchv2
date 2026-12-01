// All text people read lives here, grouped by screen, so Filipino can be added
// later. No sentence belongs anywhere else in the code.

export const strings = {
  common: {
    brand: "AeDispatch",
    brandAe: "Ae",
    brandRest: "Dispatch",
    slogan: "Act before the cases cluster.",
    skip: "Skip to main content",
    loading: "Loading…",
    retry: "Try again",
    signOut: "Sign out",
    noJs: "This page needs JavaScript to run.",
    serverError: "Something went wrong. Please try again.",
    asOf: "as of",
    none: "—",
  },

  officer: {
    office: "Daraga Health Office",
    panelName: "Municipal Dashboard",
    navLabel: "Main",
    collapse: "Close sidebar",
    expand: "Open sidebar",
    menuTitle: "Menu",
    generalTitle: "General",
    // Only pages that exist are listed. Later stages add theirs.
    nav: [{ key: "overview", label: "Dashboard", href: "/officer/", group: "menu" }],

    login: {
      title: "Welcome back",
      tagline: "Early-warning dispatch for municipal dengue vector control",
      welcome: "Sign in to the Daraga Municipal Health Office dashboard.",
      points: [
        "Ranks every barangay by dengue threat score.",
        "Nothing is dispatched until an officer confirms it.",
        "Fogging is reviewed only where cases cluster.",
      ],
      username: "Username",
      password: "Password",
      submit: "Sign in",
      busy: "Signing in…",
      wrong: "Wrong username or password.",
      showPassword: "Show password",
      hidePassword: "Hide password",
    },

    overview: {
      title: "Dashboard",
    },

    placeholder: { built: "This page is built in a later stage." },
  },
};
