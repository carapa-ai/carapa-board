import { Capacitor } from '@capacitor/core';

// Android turns an Escape key press that no view consumed into a Back press
// (framework key fallback ESCAPE -> BACK). The app has no JS backButton
// listener, so Capacitor runs webView.goBack() and the user leaves the current
// file or conversation. A keydown that is `defaultPrevented` counts as consumed,
// so an Escape that reaches the window unhandled is consumed here.
export const isAndroid = (): boolean =>
  (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') ||
  /Android/i.test(navigator.userAgent);

/**
 * Registers the fallback on `window` in the bubble phase, after the handlers of
 * dialogs, menus and fields. It never stops propagation. No-op outside Android.
 */
export function installAndroidEscapeGuard(): void {
  if (!isAndroid()) return;
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') e.preventDefault();
  });
}

const FRAME_GUARD_SCRIPT =
  "<script>addEventListener('keydown',function(e){if(e.key==='Escape')e.preventDefault();});</script>";

/**
 * Key events inside an iframe never reach the parent window, so a frame whose
 * `srcDoc` the board controls carries the same fallback. The script is appended
 * (not prepended, which would put a document with a doctype into quirks mode)
 * and only on Android; elsewhere the document is returned unchanged.
 */
export function withAndroidEscapeGuard(html: string): string {
  return isAndroid() ? html + FRAME_GUARD_SCRIPT : html;
}
