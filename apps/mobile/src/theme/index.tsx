import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { palettes, radii, space, typography, type ColorScheme, type Palette } from '@las/design-tokens';

import { usePrefs } from '@/state/prefs';

export interface Theme {
  scheme: ColorScheme;
  c: Palette;
  space: typeof space;
  radii: typeof radii;
  type: typeof typography;
}

const ThemeContext = createContext<Theme>({ scheme: 'dark', c: palettes.dark, space, radii, type: typography });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const pref = usePrefs((s) => s.theme);
  const scheme: ColorScheme = pref === 'system' ? (system === 'light' ? 'light' : 'dark') : pref;
  const value = useMemo(() => ({ scheme, c: palettes[scheme], space, radii, type: typography }), [scheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
