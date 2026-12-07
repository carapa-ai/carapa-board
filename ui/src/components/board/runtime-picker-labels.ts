import { useTranslation } from 'react-i18next';

/** Translated label props of `RuntimePicker`, shared with the Add Task dialog's texts. */
export function useRuntimePickerLabels() {
  const { t } = useTranslation('board');
  return {
    runtimeLabel: t('addDialog.runtime.label'),
    defaultRuntimeLabel: t('addDialog.runtime.default'),
    modelLabel: t('addDialog.runtime.model'),
    reasoningLabel: t('addDialog.runtime.reasoning'),
    reasoningEmptyLabel: t('addDialog.runtime.inheritReasoning'),
    presetLabel: t('addDialog.runtime.preset'),
    unavailableSuffix: t('addDialog.runtime.unavailableSuffix'),
  };
}
