import { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/lib/theme';
import { confirmAction } from '@/components/confirm-dialog';
import type { ToolCallMcpAppCsp, ToolCallMcpAppToolOutcome } from '@/lib/api';
import { validAppViewFields } from '@/lib/app-view-context';
import type { WorkspaceViewContextFields } from '@/types';
import {
  HOST_INFO,
  METHOD_NOT_FOUND,
  PROTOCOL_VERSION,
  isJsonRpcMessage,
  readStyleVariables,
  type JsonRpcMessage,
} from './mcp-app-protocol';

/**
 * Host frame for THIRD-PARTY MCP App views (extension `io.modelcontextprotocol/ui`,
 * spec 2026-01-26) — views served by connected remote MCP services through the
 * conversation tool-call route, rendered inline in the chat or in a workspace tab.
 *
 * The view is untrusted code, so it runs in two nested frames:
 *
 * - Outer frame: a srcdoc document written by the board, `sandbox="allow-scripts"`
 *   exactly, `referrerPolicy="no-referrer"`. Its first element is the CSP `<meta>`
 *   built only from the route's validated `csp` lists, and it holds one small
 *   board-written relay script that passes messages between the board page and its
 *   single child frame, checking `event.source` on both sides.
 * - Inner frame: the view's own HTML as `srcdoc`, `sandbox="allow-scripts"` exactly.
 *   It inherits the outer frame's CSP.
 *
 * The board page accepts `message` events only from the outer frame's
 * `contentWindow` and posts answers back to it.
 *
 * Host protocol (complete list the host answers): `ui/initialize` (plus
 * `availableDisplayModes: ['inline', 'fullscreen']`, the current `displayMode`,
 * `containerDimensions` and host capabilities: `openLinks` always, plus
 * `serverTools`, `message` and `updateModelContext` when the matching handler
 * prop is given); after
 * `ui/notifications/initialized`, `ui/notifications/tool-input` and
 * `ui/notifications/tool-result` once; `ui/notifications/size-changed` (inline
 * height clamped to 120-600 px, ignored in the tab); `host-context-changed` on
 * theme and tab-height changes; `ui/open-link` for `https:` URLs only, after a
 * user confirmation; `ui/request-display-mode` with `fullscreen` moves the view
 * into the workspace tab. With the handler props: `tools/call` goes to the
 * view's own server through `onCallTool` (a failure is JSON-RPC -32000 with the
 * fixed code), `ui/message` puts text into the composer draft through
 * `onInsertMessage` (never sent), `ui/update-model-context` publishes the
 * `structuredContent` identifiers as workspace view context through
 * `onUpdateModelContext`. Every other request (including these three without
 * their handler) gets JSON-RPC error -32601 and is never forwarded anywhere.
 */

/** Inline view height clamp in px, applied to `size-changed` reports. */
export const MIN_INLINE_FRAME_HEIGHT = 120;
export const MAX_INLINE_FRAME_HEIGHT = 600;
/** Height until the view reports its own size. */
const DEFAULT_FRAME_HEIGHT = 400;

/** JSON-RPC error for a refused open-link (invalid params: not an https URL). */
const INVALID_LINK_PARAMS = -32602;
/** JSON-RPC error for a cancelled open-link. */
const LINK_CANCELLED = -32603;
/** JSON-RPC errors of `tools/call`, `ui/message` and `ui/update-model-context`. */
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const TOOL_CALL_FAILED = -32000;
/** Longest text a view may put into the composer in one `ui/message`. */
const MAX_MESSAGE_TEXT_LENGTH = 8000;

/** Origin pattern re-checked on every csp list entry before it enters the policy. */
const CSP_SOURCE_PATTERN =
  /^(https?|wss?):\/\/[A-Za-z0-9.*-]{1,253}(:[0-9]{1,5})?$/;

/** Escape a string for use inside a double-quoted HTML attribute of the srcdoc. */
function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/**
 * Build the outer frame's CSP from the route's validated `csp` lists. Every entry
 * is checked again against the origin pattern; anything else is dropped. With
 * `csp: null` the policy grants no network access at all.
 */
export function buildMcpAppCsp(csp: ToolCallMcpAppCsp | null): string {
  const sanitize = (entries: unknown): string[] =>
    Array.isArray(entries)
      ? entries.filter(
          (entry): entry is string =>
            typeof entry === 'string' && CSP_SOURCE_PATTERN.test(entry),
        )
      : [];
  const resource = sanitize(csp?.resourceDomains);
  const resourceList = resource.length > 0 ? ` ${resource.join(' ')}` : '';
  const origins = (list: string[]) =>
    list.length > 0 ? list.join(' ') : "'none'";
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline'${resourceList}`,
    `style-src 'unsafe-inline'${resourceList}`,
    `img-src data:${resourceList}`,
    `font-src data:${resourceList}`,
    `media-src data:${resourceList}`,
    `connect-src ${origins(sanitize(csp?.connectDomains))}`,
    `frame-src ${origins(sanitize(csp?.frameDomains))}`,
    `base-uri ${origins(sanitize(csp?.baseUriDomains))}`,
    "form-action 'none'",
  ].join('; ');
}

/**
 * Board-written relay script of the outer frame: it only passes messages between
 * the board page (`window.parent`) and its one child frame, checking
 * `event.source` on both sides, and touches nothing else.
 */
const RELAY_SCRIPT = `(function () {
  var child = document.getElementById('carapa-mcp-app-view');
  window.addEventListener('message', function (event) {
    if (event.source === window.parent) {
      child.contentWindow.postMessage(event.data, '*');
    } else if (event.source === child.contentWindow) {
      window.parent.postMessage(event.data, '*');
    }
  });
})();`;

/**
 * The outer frame's srcdoc document: the CSP `<meta>` as its first element, the
 * relay script, and the view as the single child frame (`srcdoc`, sandboxed
 * `allow-scripts` exactly — the child inherits this document's CSP).
 */
export function buildOuterFrameDocument(csp: string, viewHtml: string): string {
  return (
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttribute(csp)}">` +
    '<!doctype html><html><head><style>' +
    'html,body{margin:0;padding:0;height:100%;overflow:hidden}' +
    'iframe{display:block;width:100%;height:100%;border:0}' +
    '</style></head><body>' +
    `<iframe id="carapa-mcp-app-view" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHtmlAttribute(viewHtml)}"></iframe>` +
    `<script>${RELAY_SCRIPT}</` +
    'script></body></html>'
  );
}

export type ThirdPartyAppDisplayMode = 'inline' | 'fullscreen';

export interface ThirdPartyAppFrameProps {
  /** Self-contained third-party view document (`text/html;profile=mcp-app`). */
  html: string;
  /** Validated csp origin lists from the route; `null` means no network access. */
  csp: ToolCallMcpAppCsp | null;
  /** Tool arguments the view was opened with, sent as tool-input. */
  toolInput: Record<string, unknown>;
  /** CallToolResult as received from the MCP server, sent as tool-result params. */
  toolResult: unknown;
  /** Accessible frame title. */
  title: string;
  /** `inline` under the tool call, `fullscreen` in a workspace tab. */
  displayMode: ThirdPartyAppDisplayMode;
  /**
   * Fixed container height in px (`fullscreen` in a workspace tab). When set,
   * the frame fills exactly this height, `size-changed` no longer resizes it,
   * and the height is advertised as `containerDimensions.height` plus pushed as
   * `host-context-changed` on later changes. In `inline` mode the view sizes
   * itself through `size-changed` (clamped to 120-600 px) and
   * `containerDimensions.maxHeight` is advertised instead.
   */
  containerHeight?: number;
  /** Called when the view asks for `fullscreen` (opens the workspace tab). */
  onRequestFullscreen?: () => void;
  /**
   * Runs a `tools/call` of the view against its own server; enables the
   * `serverTools` capability. Must resolve (never reject) with the result or a
   * fixed error code.
   */
  onCallTool?: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<ToolCallMcpAppToolOutcome>;
  /**
   * Puts `ui/message` text into the composer draft (never sent) and returns
   * false when it could not; enables the `message` capability.
   */
  onInsertMessage?: (text: string) => boolean;
  /**
   * Receives `ui/update-model-context` identifiers, or `null` to clear them
   * (also when the view starts again); enables the `updateModelContext`
   * capability. Only the workspace tab passes it.
   */
  onUpdateModelContext?: (fields: WorkspaceViewContextFields | null) => void;
}

/** The single text of a `ui/message` request, or null when it is not acceptable. */
function messageText(params: unknown): string | null {
  const p = params as { role?: unknown; content?: unknown } | null | undefined;
  if (!p || p.role !== 'user' || !Array.isArray(p.content)) return null;
  const texts: string[] = [];
  let length = 0;
  for (const block of p.content as unknown[]) {
    const b = block as { type?: unknown; text?: unknown } | null;
    if (!b || b.type !== 'text' || typeof b.text !== 'string') return null;
    length += b.text.length;
    texts.push(b.text);
  }
  const text = texts.join('\n');
  return length > MAX_MESSAGE_TEXT_LENGTH || !text.trim() ? null : text;
}

export function ThirdPartyAppFrame({
  html,
  csp,
  toolInput,
  toolResult,
  title,
  displayMode,
  containerHeight,
  onRequestFullscreen,
  onCallTool,
  onInsertMessage,
  onUpdateModelContext,
}: ThirdPartyAppFrameProps) {
  const { t } = useTranslation('mcp-apps');
  const { resolvedTheme } = useTheme();
  const outerRef = useRef<HTMLIFrameElement>(null);
  const [initialized, setInitialized] = useState(false);
  const [height, setHeight] = useState(DEFAULT_FRAME_HEIGHT);
  // Sent once per mount: tool-input/tool-result go out only after the view's
  // `initialized`, and never again (a refresh remounts the frame).
  const sentRef = useRef(false);
  // The message listener lives for the whole mount; these refs keep it stable
  // while props/theme change.
  const themeRef = useRef(resolvedTheme);
  themeRef.current = resolvedTheme;
  const displayModeRef = useRef(displayMode);
  displayModeRef.current = displayMode;
  const containerHeightRef = useRef(containerHeight);
  containerHeightRef.current = containerHeight;
  const toolInputRef = useRef(toolInput);
  toolInputRef.current = toolInput;
  const toolResultRef = useRef(toolResult);
  toolResultRef.current = toolResult;
  const onRequestFullscreenRef = useRef(onRequestFullscreen);
  onRequestFullscreenRef.current = onRequestFullscreen;
  const onCallToolRef = useRef(onCallTool);
  onCallToolRef.current = onCallTool;
  const onInsertMessageRef = useRef(onInsertMessage);
  onInsertMessageRef.current = onInsertMessage;
  const onUpdateModelContextRef = useRef(onUpdateModelContext);
  onUpdateModelContextRef.current = onUpdateModelContext;
  // Last hostContext values the view was told about (initialize answer or a
  // host-context-changed notification), for diffing later changes.
  const notifiedContextRef = useRef<{
    containerHeight?: number;
    theme?: string;
  } | null>(null);

  // The outer srcdoc frame has an opaque origin, so the only usable target
  // origin is '*'; nothing secret is ever posted (only the tool input/result
  // the view renders and JSON-RPC answers).
  const post = (message: JsonRpcMessage) => {
    outerRef.current?.contentWindow?.postMessage(message, '*');
  };

  const outerSrcDoc = useMemo(
    () => buildOuterFrameDocument(buildMcpAppCsp(csp), html),
    [csp, html],
  );

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      // Only the outer frame's own window may talk to the host.
      if (event.source !== outerRef.current?.contentWindow) return;
      if (!isJsonRpcMessage(event.data)) return;
      const message = event.data;
      if (typeof message.method !== 'string') return; // responses are ignored
      const hasId = message.id !== undefined && message.id !== null;

      if (message.method === 'ui/initialize' && hasId) {
        // A view that starts (again) has not published anything yet.
        onUpdateModelContextRef.current?.(null);
        const mode = displayModeRef.current;
        post({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            hostInfo: HOST_INFO,
            hostCapabilities: {
              openLinks: true,
              ...(onCallToolRef.current && { serverTools: {} }),
              ...(onInsertMessageRef.current && { message: {} }),
              ...(onUpdateModelContextRef.current && {
                updateModelContext: {},
              }),
            },
            hostContext: {
              theme: themeRef.current,
              displayMode: mode,
              availableDisplayModes: ['inline', 'fullscreen'],
              platform: Capacitor.isNativePlatform() ? 'mobile' : 'web',
              containerDimensions:
                mode === 'fullscreen' &&
                containerHeightRef.current !== undefined
                  ? { height: containerHeightRef.current }
                  : { maxHeight: MAX_INLINE_FRAME_HEIGHT },
              styles: { variables: readStyleVariables() },
            },
          },
        });
        // Record the context this answer just told the view, so the
        // post-initialized effect diffs against it: a containerHeight or theme
        // change made between the answer and `initialized` is then posted once
        // instead of being mistaken for the baseline.
        notifiedContextRef.current = {
          containerHeight: containerHeightRef.current,
          theme: themeRef.current,
        };
        return;
      }
      if (message.method === 'ui/notifications/initialized') {
        setInitialized(true);
        return;
      }
      if (message.method === 'ui/notifications/size-changed') {
        // In the tab the host owns the frame height.
        if (displayModeRef.current === 'fullscreen') return;
        const heightParam = (message.params as { height?: unknown } | undefined)
          ?.height;
        const reported = Number(heightParam);
        if (Number.isFinite(reported)) {
          setHeight(
            Math.min(
              MAX_INLINE_FRAME_HEIGHT,
              Math.max(MIN_INLINE_FRAME_HEIGHT, reported),
            ),
          );
        }
        return;
      }
      if (message.method === 'ui/open-link' && hasId) {
        const urlParam = (message.params as { url?: unknown } | undefined)?.url;
        let parsed: URL | null = null;
        if (typeof urlParam === 'string') {
          try {
            parsed = new URL(urlParam);
          } catch {
            parsed = null;
          }
        }
        // Only https: URLs are ever offered to the user; anything else is refused.
        if (!parsed || parsed.protocol !== 'https:') {
          post({
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code: INVALID_LINK_PARAMS,
              message: 'Only https: links can be opened',
            },
          });
          return;
        }
        const confirmed = await confirmAction(
          t('openLink.message', { url: parsed.href }),
          {
            title: t('openLink.title'),
            confirmLabel: t('openLink.confirm'),
            cancelLabel: t('common:cancel'),
          },
        );
        if (!confirmed) {
          post({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: LINK_CANCELLED, message: 'Link opening cancelled' },
          });
          return;
        }
        window.open(parsed.href, '_blank', 'noopener,noreferrer');
        post({ jsonrpc: '2.0', id: message.id, result: {} });
        return;
      }
      if (message.method === 'ui/request-display-mode' && hasId) {
        const requested = (message.params as { mode?: unknown } | undefined)
          ?.mode;
        if (requested === 'fullscreen') {
          // Same as the "Open in workspace" button: the parent opens (or
          // focuses) the workspace tab and the view restarts there.
          onRequestFullscreenRef.current?.();
          post({
            jsonrpc: '2.0',
            id: message.id,
            result: { mode: 'fullscreen' },
          });
        } else {
          // `inline` while in the tab (or any other mode) moves nothing.
          post({
            jsonrpc: '2.0',
            id: message.id,
            result: { mode: displayModeRef.current },
          });
        }
        return;
      }
      const callTool = onCallToolRef.current;
      if (message.method === 'tools/call' && hasId && callTool) {
        const params = message.params as
          | { name?: unknown; arguments?: unknown }
          | undefined;
        const args = params?.arguments ?? {};
        if (
          typeof params?.name !== 'string' ||
          typeof args !== 'object' ||
          args === null ||
          Array.isArray(args)
        ) {
          post({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: INVALID_PARAMS, message: 'Invalid params' },
          });
          return;
        }
        const outcome = await callTool(
          params.name,
          args as Record<string, unknown>,
        );
        post(
          'result' in outcome
            ? {
                jsonrpc: '2.0',
                id: message.id,
                result: outcome.result,
              }
            : {
                jsonrpc: '2.0',
                id: message.id,
                error: { code: TOOL_CALL_FAILED, message: outcome.error },
              },
        );
        return;
      }
      const insertMessage = onInsertMessageRef.current;
      if (message.method === 'ui/message' && hasId && insertMessage) {
        const text = messageText(message.params);
        if (text === null) {
          post({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: INVALID_PARAMS, message: 'Invalid params' },
          });
        } else if (!insertMessage(text)) {
          post({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: INTERNAL_ERROR, message: 'Conversation not open' },
          });
        } else {
          post({ jsonrpc: '2.0', id: message.id, result: {} });
        }
        return;
      }
      const updateContext = onUpdateModelContextRef.current;
      if (
        message.method === 'ui/update-model-context' &&
        hasId &&
        updateContext
      ) {
        const structured = (
          message.params as { structuredContent?: unknown } | undefined
        )?.structuredContent;
        if (
          structured === undefined ||
          structured === null ||
          (typeof structured === 'object' &&
            !Array.isArray(structured) &&
            Object.keys(structured).length === 0)
        ) {
          updateContext(null);
        } else if (validAppViewFields(structured, 'mcp-app')) {
          updateContext(structured);
        } else {
          post({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: INVALID_PARAMS, message: 'Invalid params' },
          });
          return;
        }
        post({ jsonrpc: '2.0', id: message.id, result: {} });
        return;
      }
      // Any other request (resources/read, sampling, ..., and tools/call,
      // ui/message or model-context updates without their handler) is refused
      // and never forwarded anywhere. Unknown notifications are ignored.
      if (hasId) {
        post({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: METHOD_NOT_FOUND, message: 'Method not found' },
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [t]);

  // Nothing is sent before `initialized`; then tool-input and tool-result once.
  useEffect(() => {
    if (!initialized || sentRef.current) return;
    sentRef.current = true;
    post({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-input',
      params: { arguments: toolInputRef.current },
    });
    post({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: toolResultRef.current as JsonRpcMessage['params'],
    });
  }, [initialized]);

  // After `initialized`, a changed containerHeight or theme is pushed once as
  // `ui/notifications/host-context-changed` with only the changed fields. The
  // initialize answer already recorded the notified baseline, so the first run
  // after `initialized` diffs against it and posts a change made during the
  // handshake exactly once. A view that never sent `ui/initialize` still gets
  // its baseline recorded here without a notification.
  useEffect(() => {
    if (!initialized) return;
    const prev = notifiedContextRef.current;
    if (prev === null) {
      notifiedContextRef.current = { containerHeight, theme: resolvedTheme };
      return;
    }
    const changed: {
      containerDimensions?: { height?: number };
      theme?: string;
      styles?: { variables: Record<string, string> };
    } = {};
    if (prev.containerHeight !== containerHeight) {
      changed.containerDimensions =
        containerHeight !== undefined ? { height: containerHeight } : {};
    }
    if (prev.theme !== resolvedTheme) {
      changed.theme = resolvedTheme;
      changed.styles = { variables: readStyleVariables() };
    }
    notifiedContextRef.current = { containerHeight, theme: resolvedTheme };
    if (Object.keys(changed).length === 0) return;
    post({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: changed,
    });
  }, [initialized, containerHeight, resolvedTheme]);

  // A fixed containerHeight (the tab) wins over the view-reported height.
  const frameHeight =
    displayMode === 'fullscreen' && containerHeight !== undefined
      ? containerHeight
      : height;

  return (
    <iframe
      ref={outerRef}
      data-ui="mcp-app-third-party-frame"
      title={title}
      srcDoc={outerSrcDoc}
      // The view is third-party code: two nested frames, both sandboxed
      // "allow-scripts" exactly (never allow-same-origin, forms, popups, top
      // navigation or downloads), no referrer, and the board-written outer
      // document's CSP meta governs both frames.
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="w-full border-0 bg-transparent"
      style={{ height: `${frameHeight}px` }}
    />
  );
}
