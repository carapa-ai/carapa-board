import { createRoot, type Root } from 'react-dom/client';
import { ConfirmDialogHost } from '@/components/confirm-dialog';
import { initI18n } from '@/lib/i18n';
import {
  ThirdPartyAppFrame,
  type ThirdPartyAppFrameProps,
} from './third-party-app-frame';

// The harness bypasses main.tsx, so pin the English translations here.
initI18n('en');

let root: Root | null = null;

/** Mount the third-party MCP App frame (plus the confirm dialog host) for the browser suite. */
export function mountThirdPartyFrameHarness(
  element: HTMLElement,
  props: ThirdPartyAppFrameProps,
) {
  root?.unmount();
  root = createRoot(element);
  root.render(
    <>
      <ConfirmDialogHost />
      <ThirdPartyAppFrame {...props} />
    </>,
  );
}

export function unmountThirdPartyFrameHarness() {
  root?.unmount();
  root = null;
}
