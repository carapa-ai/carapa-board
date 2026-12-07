import { CircleHelp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { ToolbarIconButton } from './workspace-toolbar';
import { HTML_EDITOR_HELP } from './html-editor-help';

/** macOS, iPadOS and iOS show ⌘ where the help lists `Mod`. */
function usesCommandKey(): boolean {
  if (typeof navigator === 'undefined') return false;
  const uaData = (navigator as { userAgentData?: { platform?: string } })
    .userAgentData;
  return /Mac|iPhone|iPad|iPod/i.test(
    `${uaData?.platform ?? ''} ${navigator.platform} ${navigator.userAgent}`,
  );
}

function keyLabel(key: string, command: boolean): string {
  return key.replace(/\bMod\b/g, command ? '⌘' : 'Ctrl');
}

/**
 * Help icon for the HTML editor's mode bar and the popup it opens. The popup
 * only reads the static list in `html-editor-help.ts`; it holds no editor
 * state, and its focus trap leaves the editor's draft and selection alone.
 */
export function HtmlEditorHelp() {
  const { t } = useTranslation('chat-parts');
  const command = usesCommandKey();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <ToolbarIconButton
          size="icon-xs"
          data-ui="html-editor-help"
          label={t('htmlEditorHelp.button')}
        >
          <CircleHelp className="size-3" />
        </ToolbarIconButton>
      </DialogTrigger>
      <DialogContent
        data-ui="html-editor-help-dialog"
        className="sm:max-w-2xl"
        // The dialog is portaled but React events still bubble to the mode bar,
        // whose Ctrl+S would save the draft.
        onKeyDown={(event) => event.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>{t('htmlEditorHelp.title')}</DialogTitle>
          <DialogDescription>
            {t('htmlEditorHelp.description')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-5">
          {HTML_EDITOR_HELP.map((section) => (
            <section key={section.title} className="min-w-0">
              <h3 className="mb-2 text-sm font-semibold">{section.title}</h3>
              <dl className="flex flex-col gap-2">
                {section.rows.map((row) => (
                  <div
                    key={`${row.keys.join('|')}:${row.text}`}
                    className="flex min-w-0 flex-col gap-1 text-sm sm:flex-row sm:gap-3"
                  >
                    <dt className="flex shrink-0 flex-wrap content-start gap-1 sm:w-44">
                      {row.keys.map((key) => (
                        <kbd
                          key={key}
                          className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs"
                        >
                          {keyLabel(key, command)}
                        </kbd>
                      ))}
                    </dt>
                    <dd className="min-w-0 flex-1 break-words text-muted-foreground">
                      {row.text}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
