export interface Settings {
  orientation: 'heading' | 'north';
  voice: boolean;
  /** Colour every road by whether it's ridden on Wandrer, once a Wandrer roads file is loaded. */
  wandrer: boolean;
  /** The zoom the map follows you at when you're riding without a route. */
  freeZoom: number;
}

const KEY = 'maps.settings';
const DEFAULTS: Settings = { orientation: 'heading', voice: false, wandrer: true, freeZoom: 16 };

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
