// App theme: follow the phone (system), or force light or dark. Saved per device.
import { useEffect, useState } from "react";

export type ThemePref = "system" | "light" | "dark";
const KEY = "tp-theme";
const COLORS = { light: "#FFF8EE", dark: "#1d1820" };
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

export function getThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function apply(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && media().matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? COLORS.dark : COLORS.light);
}

/** Keeps the page in sync with the phone's setting while the pref is "system". Call once at startup. */
export function initTheme() {
  apply(getThemePref());
  media().addEventListener("change", () => {
    if (getThemePref() === "system") apply("system");
  });
}

export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(getThemePref);
  useEffect(() => apply(pref), [pref]);
  return [
    pref,
    (p) => {
      try {
        if (p === "system") localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, p);
      } catch {
        /* storage blocked: the choice lasts until the app is closed */
      }
      setPref(p);
    },
  ];
}
