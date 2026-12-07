import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { TabsContent } from '@/components/ui/tabs';
import { TAB_CONTENT_CLASS, type FormProps } from './shared';

interface PreferencesTabProps extends FormProps {
  memberPrefs: string;
  setMemberPrefs: (prefs: string) => void;
  pushPref: boolean | null;
  setPushPref: (pref: boolean | null) => void;
  pushEffective: boolean;
}

/** Per-(user, project) preferences; stored outside the ProjectSettings blob. */
export function PreferencesTab({
  memberPrefs,
  setMemberPrefs,
  pushPref,
  setPushPref,
  pushEffective,
}: PreferencesTabProps) {
  const { t } = useTranslation('project-settings');
  return (
    <TabsContent
      value="preferences"
      data-ui="project-settings-tab-preferences"
      className={TAB_CONTENT_CLASS}
    >
      <div className="space-y-6">
        <div className="space-y-2">
          <label
            className="text-sm font-medium"
            htmlFor="settings-member-prefs"
          >
            {t('preferences.mine.label')}
          </label>
          <Textarea
            id="settings-member-prefs"
            placeholder={t('preferences.mine.placeholder')}
            value={memberPrefs}
            onChange={(e) => setMemberPrefs(e.target.value)}
            rows={6}
          />
          <p className="text-xs text-muted-foreground">
            {t('preferences.mine.hint')}
          </p>
        </div>

        <div className="space-y-2 border-t border-border pt-4">
          <div className="text-sm font-medium">
            {t('preferences.push.title')}
          </div>
          <div className="flex items-start gap-3">
            <Checkbox
              id="settings-push-pref"
              checked={pushPref === true}
              onCheckedChange={(v) => setPushPref(v === true)}
            />
            <div className="flex-1 space-y-1">
              <label
                htmlFor="settings-push-pref"
                className="text-sm cursor-pointer"
              >
                {t('preferences.push.label')}
              </label>
              <p className="text-xs text-muted-foreground">
                {pushEffective
                  ? t('preferences.push.receiving')
                  : t('preferences.push.notReceiving')}{' '}
                {t('preferences.push.optIn')}
              </p>
              {pushPref !== null && (
                <button
                  type="button"
                  onClick={() => setPushPref(null)}
                  className="text-xs text-muted-foreground underline hover:text-foreground"
                >
                  {t('preferences.push.useDefault')}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </TabsContent>
  );
}
