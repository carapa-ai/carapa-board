// Older Android (≤10 / API < 30) WebViews collapse the layout viewport to ~36 px
// when the IME opens with adjustResize, and report no signal with adjustNothing.
// We apply a JS-driven workaround only for those devices; on newer Androids the
// platform handles the keyboard correctly and the original CSS-only layout works.
export const isOldAndroid = (() => {
  const m = /Android (\d+)/.exec(navigator.userAgent);
  if (!m) return false;
  return parseInt(m[1], 10) < 11;
})();

/** macOS, iPadOS and iOS show ⌘ where other platforms show Ctrl. */
export const usesCommandKey = (() => {
  if (typeof navigator === 'undefined') return false;
  const uaData = (navigator as { userAgentData?: { platform?: string } })
    .userAgentData;
  return /Mac|iPhone|iPad|iPod/i.test(
    `${uaData?.platform ?? ''} ${navigator.platform} ${navigator.userAgent}`,
  );
})();

/** Platform hint for a single-key shortcut: `⌘B` on Apple platforms, `Ctrl+B` elsewhere. */
export function shortcutHint(key: string): string {
  return usesCommandKey ? `⌘${key}` : `Ctrl+${key}`;
}
