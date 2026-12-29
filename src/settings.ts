export interface Settings {
  orientation: 'heading' | 'north';
  voice: boolean;
  /** Colour every road by whether it's ridden on Wandrer, once a Wandrer roads file is loaded. */
  wandrer: boolean;
}

const KEY = 'maps.settings';
const DEFAULTS: Settings = { orientation: 'heading', voice: false, wandrer: true };

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings) {
  localStorage.setItem(KEY, JSON.stringify(s));
}
