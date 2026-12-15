import AsyncStorage from '@react-native-async-storage/async-storage';
import { setBackgroundColorAsync } from 'expo-system-ui';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Platform, useColorScheme } from 'react-native';

import { palettes, readAppearance, resolveAppearance } from './lib/appearance';
import type { AppearancePreference, Palette, ThemeName } from './lib/appearance';

const APPEARANCE_KEY = 'ai-chat.appearance.v1';
export const ThemeContext = createContext<ThemeName>('light');

export function themedStyles<T>(build: (colors: Palette) => T) {
  function createTheme(scheme: ThemeName) {
    const colors = palettes[scheme];
    const inputProps = Platform.OS === 'android'
      ? { selectionColor: colors.selection, cursorColor: colors.primary, selectionHandleColor: colors.primary }
      : { keyboardAppearance: scheme, selectionColor: colors.primary };
    return { colors, styles: build(colors), inputProps };
  }
  const themes = { light: createTheme('light'), dark: createTheme('dark') };
  return function useStyles() {
    return themes[useContext(ThemeContext)];
  };
}

export function useAppAppearance() {
  const system = useColorScheme();
  const [preference, setPreference] = useState<AppearancePreference>();
  const [error, setError] = useState('');
  const pending = useRef(Promise.resolve());
  const scheme = resolveAppearance(preference ?? 'system', system);

  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(APPEARANCE_KEY).then((value) => {
      if (active) setPreference(readAppearance(value));
    }).catch(() => {
      if (!active) return;
      setPreference('system');
      setError('外观设置读取失败，已暂时跟随系统。');
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (preference) void setBackgroundColorAsync(palettes[scheme].background).catch(() => undefined);
  }, [scheme, preference]);

  function change(next: AppearancePreference) {
    setPreference(next);
    setError('');
    const saved = pending.current.then(() => AsyncStorage.setItem(APPEARANCE_KEY, next)).catch(() => {
      if (pending.current === saved) setError('本次外观设置保存失败，点选可重试。');
    });
    pending.current = saved;
  }

  return { scheme, preference, error, change };
}

function fontFamily(name: string): string {
  return Platform.OS === 'web'
    ? `${name}, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif`
    : name;
}

export const fonts = {
  regular: fontFamily('Inter_400Regular'),
  medium: fontFamily('Inter_500Medium'),
  semibold: fontFamily('Inter_600SemiBold'),
  bold: fontFamily('Inter_700Bold'),
};
