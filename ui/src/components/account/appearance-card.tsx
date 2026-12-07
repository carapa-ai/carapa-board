import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Select, SelectItem } from '@/components/ui/select';
import { SYSTEM, useLanguage } from '@/lib/i18n';
import { useTheme, type ThemePreference } from '@/lib/theme';

const themeOptions: { value: ThemePreference; labelKey: string }[] = [
  { value: 'system', labelKey: 'appearance.system' },
  { value: 'light', labelKey: 'appearance.theme.light' },
  { value: 'dark', labelKey: 'appearance.theme.dark' },
];

/**
 * Appearance switcher. The theme and language preferences are stored per
 * device in localStorage (lib/theme.ts, lib/i18n.ts), not in the server
 * account preferences, so they apply before the first paint and can differ
 * between the phone and the desktop.
 */
export function AppearanceCard() {
  const { t } = useTranslation('account');
  const { preference, setPreference } = useTheme();
  const {
    preference: languagePreference,
    languages,
    setPreference: setLanguagePreference,
  } = useLanguage();

  return (
    <Card data-ui="appearance-card">
      <CardContent className="space-y-4 p-6">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base">{t('appearance.title')}</CardTitle>
            <Badge variant="secondary" data-ui="appearance-scope-device-only">
              {t('appearance.deviceOnly')}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {t('appearance.description')}
          </p>
        </div>
        <label className="block space-y-2">
          <span className="text-sm font-medium">
            {t('appearance.theme.label')}
          </span>
          <Select
            data-ui="theme-select"
            className="w-full"
            value={preference}
            onValueChange={(value) => setPreference(value as ThemePreference)}
          >
            {themeOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {t(option.labelKey)}
              </SelectItem>
            ))}
          </Select>
        </label>
        <label className="block space-y-2">
          <span className="text-sm font-medium">
            {t('appearance.language.label')}
          </span>
          <Select
            data-ui="account-language-select"
            className="w-full"
            value={languagePreference}
            onValueChange={setLanguagePreference}
          >
            <SelectItem value={SYSTEM}>{t('appearance.system')}</SelectItem>
            {languages.map((language) => (
              <SelectItem key={language.code} value={language.code}>
                {language.name}
              </SelectItem>
            ))}
          </Select>
        </label>
      </CardContent>
    </Card>
  );
}
