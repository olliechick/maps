export interface Settings {
  orientation: 'heading' | 'north';
  voice: boolean;
}

const KEY = 'maps.settings';
const DEFAULTS: Settings = { orientation: 'heading', voice: false };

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
