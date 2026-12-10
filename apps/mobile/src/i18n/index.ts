import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';
import { I18nManager, Platform } from 'react-native';
import { ApiError } from '@las/api-client';

import { ar } from './ar';
import { en } from './en';

export type Language = 'en' | 'ar';
export const LANGUAGES: readonly Language[] = ['en', 'ar'];
export const RTL_LANGUAGES: readonly Language[] = ['ar'];

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof en };
  }
}

export function systemLanguage(): Language {
  const code = getLocales()[0]?.languageCode ?? 'en';
  return (LANGUAGES as readonly string[]).includes(code) ? (code as Language) : 'en';
}

export function resolveLanguage(pref: 'system' | Language): Language {
  return pref === 'system' ? systemLanguage() : pref;
}

/**
 * React Native applies layout direction at launch. Returns true when the requested direction
 * differs from the running one, so the UI can ask for a restart.
 */
export function applyDirection(lang: Language): boolean {
  const rtl = RTL_LANGUAGES.includes(lang);
  if (Platform.OS === 'web') {
    if (typeof document !== 'undefined') {
      document.documentElement.dir = rtl ? 'rtl' : 'ltr';
      document.documentElement.lang = lang;
    }
    return false;
  }
  I18nManager.allowRTL(rtl);
  I18nManager.forceRTL(rtl);
  return I18nManager.isRTL !== rtl;
}

export function initI18n(pref: 'system' | Language): typeof i18n {
  const lng = resolveLanguage(pref);
  if (!i18n.isInitialized) {
    void i18n.use(initReactI18next).init({
      resources: { en: { translation: en }, ar: { translation: ar } },
      lng,
      fallbackLng: 'en',
      interpolation: { escapeValue: false },
      returnNull: false,
    });
  } else if (i18n.language !== lng) {
    void i18n.changeLanguage(lng);
  }
  applyDirection(lng);
  return i18n;
}

/** User-facing message for any error, using the server's error code when there is one. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    const key = `errors.${e.code}`;
    if (i18n.exists(key)) return i18n.t(key as 'errors.unknown');
    return e.message || i18n.t('errors.unknown');
  }
  return i18n.t('errors.unknown');
}

export default i18n;
