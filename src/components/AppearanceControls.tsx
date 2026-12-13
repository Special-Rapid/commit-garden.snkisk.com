import { usePreferences } from '../lib/preferences';

export function AppearanceControls() {
  const { locale, setLocale, themePreference, setThemePreference } = usePreferences();
  const ja = locale === 'ja';
  const themes = ja
    ? { system: '自動', light: 'ライト', dark: 'ダーク' }
    : { system: 'Auto', light: 'Light', dark: 'Dark' };

  return (
    <div className="appearance-controls" role="group" aria-label={ja ? '表示設定' : 'Display preferences'}>
      <div className="theme-options" role="group" aria-label={ja ? 'テーマ' : 'Theme'}>
        {(['system', 'light', 'dark'] as const).map((option) => (
          <button key={option} type="button" className="preference-button"
            aria-pressed={themePreference === option} onClick={() => setThemePreference(option)}>
            {themes[option]}
          </button>
        ))}
      </div>
      <button type="button" className="preference-button" lang={ja ? 'en' : 'ja'}
        onClick={() => setLocale(ja ? 'en' : 'ja')}
        aria-label={ja ? 'EN, switch to English' : '日本語に切り替え'}>
        {ja ? 'EN' : '日本語'}
      </button>
    </div>
  );
}
