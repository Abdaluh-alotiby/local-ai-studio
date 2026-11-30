/**
 * Local AI Studio design tokens.
 *
 * Direction: a dark, OLED-black creative workstation. Media is the hero, so chrome stays neutral
 * and recedes; one warm accent ("ember") marks primary actions and live GPU work, and a cool
 * secondary ("signal") is reserved for data (telemetry, progress). Gradients appear only on the
 * live-generation surface.
 */

export type ColorScheme = 'dark' | 'light';

export interface Palette {
  /** App background. Pure black in dark mode for OLED. */
  bg: string;
  /** Raised surfaces: sheets, inputs, tiles. */
  surface: string;
  surfaceRaised: string;
  /** Hairlines and dividers. */
  border: string;
  borderStrong: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  /** Primary action and "GPU is working" accent. */
  accent: string;
  accentPressed: string;
  onAccent: string;
  accentSoft: string;
  /** Data visualisation: progress, telemetry. */
  signal: string;
  signalSoft: string;
  success: string;
  warning: string;
  danger: string;
  dangerSoft: string;
  overlay: string;
  skeleton: string;
  skeletonHighlight: string;
}

export const palettes: Record<ColorScheme, Palette> = {
  dark: {
    bg: '#000000',
    surface: '#0E0E10',
    surfaceRaised: '#17171A',
    border: '#232328',
    borderStrong: '#34343B',
    text: '#F4F2EE',
    textSecondary: '#A6A39D',
    textTertiary: '#6B6964',
    accent: '#FF7A45',
    accentPressed: '#E8622E',
    onAccent: '#140A05',
    accentSoft: 'rgba(255, 122, 69, 0.14)',
    signal: '#7CC4FF',
    signalSoft: 'rgba(124, 196, 255, 0.14)',
    success: '#5FD08F',
    warning: '#F5C451',
    danger: '#FF5D5D',
    dangerSoft: 'rgba(255, 93, 93, 0.14)',
    overlay: 'rgba(0, 0, 0, 0.72)',
    skeleton: '#121215',
    skeletonHighlight: '#1C1C21',
  },
  light: {
    bg: '#FAF9F7',
    surface: '#FFFFFF',
    surfaceRaised: '#F1EFEB',
    border: '#E4E1DB',
    borderStrong: '#CFCBC3',
    text: '#141311',
    textSecondary: '#5E5B55',
    textTertiary: '#8F8B84',
    accent: '#E5602A',
    accentPressed: '#C94E1D',
    onAccent: '#FFFFFF',
    accentSoft: 'rgba(229, 96, 42, 0.12)',
    signal: '#1F7AD1',
    signalSoft: 'rgba(31, 122, 209, 0.10)',
    success: '#1E9A57',
    warning: '#B7860B',
    danger: '#D33A3A',
    dangerSoft: 'rgba(211, 58, 58, 0.10)',
    overlay: 'rgba(20, 19, 17, 0.55)',
    skeleton: '#EDEAE5',
    skeletonHighlight: '#F6F4F1',
  },
};

/** 4-pt spacing scale. */
export const space = { 0: 0, 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32, 10: 40, 12: 48, 16: 64 } as const;
export type Space = keyof typeof space;

export const radii = { xs: 6, sm: 10, md: 14, lg: 20, xl: 28, pill: 999 } as const;

/** Minimum touch target (Apple HIG 44 pt, Material 48 dp). */
export const hitTarget = 44;

export const fontWeights = { regular: '400', medium: '500', semibold: '600', bold: '700' } as const;

/**
 * Type scale. Sizes are restrained on purpose ("avoid oversized text"); hierarchy comes from
 * weight, color and spacing more than size.
 */
export const typography = {
  display: { fontSize: 30, lineHeight: 36, fontWeight: fontWeights.semibold, letterSpacing: -0.6 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: fontWeights.semibold, letterSpacing: -0.3 },
  heading: { fontSize: 17, lineHeight: 22, fontWeight: fontWeights.semibold, letterSpacing: -0.2 },
  body: { fontSize: 15, lineHeight: 21, fontWeight: fontWeights.regular, letterSpacing: 0 },
  bodyStrong: { fontSize: 15, lineHeight: 21, fontWeight: fontWeights.medium, letterSpacing: 0 },
  label: { fontSize: 13, lineHeight: 18, fontWeight: fontWeights.medium, letterSpacing: 0.1 },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: fontWeights.regular, letterSpacing: 0.1 },
  /** Uppercase section labels. */
  overline: { fontSize: 11, lineHeight: 14, fontWeight: fontWeights.semibold, letterSpacing: 0.9 },
  /** Tabular numbers for telemetry. */
  mono: { fontSize: 13, lineHeight: 18, fontWeight: fontWeights.medium, letterSpacing: 0 },
} as const;
export type TypographyVariant = keyof typeof typography;

/** Spring presets (Reanimated `withSpring` configs) and durations in ms. */
export const motion = {
  spring: {
    snappy: { damping: 22, stiffness: 320, mass: 0.9 },
    gentle: { damping: 20, stiffness: 180, mass: 1 },
    sheet: { damping: 28, stiffness: 260, mass: 1 },
  },
  duration: { instant: 90, fast: 160, normal: 240, slow: 380 },
  /** Scale applied to pressed buttons and tiles. */
  pressScale: 0.97,
} as const;

export const tokens = { palettes, space, radii, hitTarget, typography, motion, fontWeights } as const;
export default tokens;
