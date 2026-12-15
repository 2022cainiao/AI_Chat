export type AppearancePreference = 'system' | 'light' | 'dark';
export type ThemeName = 'light' | 'dark';

export function readAppearance(value: string | null): AppearancePreference {
  return value === 'dark' || value === 'light' ? value : 'system';
}

export function resolveAppearance(preference: AppearancePreference, system: string | null): ThemeName {
  if (preference !== 'system') return preference;
  return system === 'dark' ? 'dark' : 'light';
}

const light = {
  background: '#F5F6F2',
  surface: '#FFFFFF',
  inset: '#EBEFE9',
  text: '#202E28',
  muted: '#53645B',
  border: '#D6DED8',
  primary: '#246248',
  selection: '#ACD8C3',
  primarySoft: '#DFEFE5',
  userBubble: '#DDEDE3',
  disabled: '#D8E0DA',
  danger: '#A33830',
  dangerSoft: '#FCE8E4',
  onPrimary: '#FFFFFF',
  onDanger: '#FFFFFF',
  overlay: '#101814F7',
  scrim: '#10241C66',
  shadow: '0 3px 14px rgba(32, 46, 40, 0.07)',
};

const dark: typeof light = {
  background: '#111815',
  surface: '#1C2622',
  inset: '#26332D',
  text: '#E9F1EB',
  muted: '#B0C2B8',
  border: '#394C43',
  primary: '#91DAB2',
  selection: '#3B6751',
  primarySoft: '#243F33',
  userBubble: '#234133',
  disabled: '#394A41',
  danger: '#FFADA3',
  dangerSoft: '#462825',
  onPrimary: '#102C20',
  onDanger: '#401713',
  overlay: '#060B09FA',
  scrim: '#020805A6',
  shadow: '0 3px 14px rgba(0, 0, 0, 0.2)',
};

export const palettes = { light, dark };
export type Palette = typeof light;
