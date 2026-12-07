import {
  isBareFileLineReference,
  projectFileFromHref,
  servedArtifactUrl,
  type MarkdownFileOpenHandler,
} from '@/lib/project-file-links';
import {
  KnowledgeComposerContext,
  parseKnowledgeReference,
  openKnowledgeReference,
} from '@/lib/knowledge-reference';
import {
  appLinkPath,
  isPlainLeftClick,
  navigateToAppPath,
} from '@/lib/app-links';
import { useTheme } from '@/lib/theme';
import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useMemo,
  useEffect,
  useLayoutEffect,
} from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown, {
  defaultUrlTransform,
  type ExtraProps,
  type Options,
} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import {
  Copy,
  Check,
  Send,
  ChevronDown,
  ChevronUp,
  Play,
  Columns3,
  Loader2,
  TriangleAlert,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { normalizeAskUserQuestions } from '@/lib/ask-user-question';
import { ProposalFence } from '@/components/proposal-card';
import { ImageHoverPreview } from '@/components/image-hover-preview';
import {
  ImageTapViewer,
  isTouchPointerType,
} from '@/components/image-tap-viewer';
import { SecureImage } from '@/components/secure-image';
import { ToolCallAppView } from '@/components/mcp-apps/tool-call-app-view';
import { cn } from '@/lib/utils';
import type { ToolCallDisplay } from '@/types';
// Bundles both highlight.js themes scoped under .light/.dark (see lib/hljs-themes).
import '@/lib/hljs-themes';

/** Context to pass a send-message callback into deeply nested markdown renderers */
export interface QuestionSubmission {
  codexRequestId?: string;
  answers?: QuestionAnswers;
}
/** Structured answers of a question form, keyed by question id. */
export type QuestionAnswers = Record<string, { answers: string[] }>;
/**
 * The user's answer to a question form: its text, plus the structured answers
 * when they were stored with it. The structured answers restore the form by
 * question id; the text is parsed only without them.
 */
export interface QuestionAnswerValue {
  text: string;
  answers?: QuestionAnswers;
}
/** A rejected promise tells the question card the send failed so it can unlock. */
export type QuestionSendHandler = (
  text: string,
  submission?: QuestionSubmission,
) => void | Promise<unknown>;
const MarkdownSendContext = createContext<QuestionSendHandler | null>(null);

/** Context to pass the user's answer text into question cards for highlight restoration */
const MarkdownAnswerContext = createContext<QuestionAnswerValue | null>(null);
/**
 * Stored answers of question forms, by the request id of the form. A form
 * listed here is answered even while its turn is still streaming: the live
 * bubble has no following user message to restore it from, and its own
 * "submitted" state is lost whenever the bubble remounts.
 */
export const MarkdownAnswersByRequestIdContext = createContext<ReadonlyMap<
  string,
  QuestionAnswerValue
> | null>(null);
const MarkdownPlanContext = createContext<
  ((artifactPath: string) => void) | null
>(null);
export interface PlanKanbanAction {
  artifactPath: string;
  planTitle?: string;
  planText?: string;
}
const MarkdownPlanKanbanContext = createContext<
  ((plan: PlanKanbanAction) => Promise<void>) | null
>(null);
const MarkdownArtifactOpenContext =
  createContext<MarkdownFileOpenHandler | null>(null);

/**
 * Opens a link to the project's published app in the App workspace tab.
 *
 * Provided only by a conversation chat whose project has an App tab. The
 * handler resolves the href and returns true when its origin equals the
 * publication origin and the App tab was sent there; the default navigation
 * is then prevented. Every other link (and every chat without an App tab)
 * keeps the browser behaviour.
 */
export const MarkdownPublishedAppLinkContext = createContext<
  ((href: string) => boolean) | null
>(null);

/**
 * Notified when a link to one of the app's own routes is activated.
 *
 * The router cannot act on a link to the route that is already open (the URL
 * does not change), so the provider — for example the objective page — uses
 * this to react to a repeated activation.
 *
 * The handler may return a promise: the navigation waits for it, so the
 * provider can ask the user first. The answer decides what happens:
 * - `true`: the provider handled the activation and already asked the active
 *   preview whether it may be left, so the navigation must not ask again.
 * - `false`: the activation is vetoed; the link does nothing at all, which
 *   lets the provider keep the current state (for example an unsaved editor
 *   draft) untouched.
 * - nothing: the provider did not handle the activation; the navigation runs
 *   as usual.
 */
export const MarkdownAppLinkContext = createContext<
  ((path: string) => void | boolean | Promise<void | boolean>) | null
>(null);

/** True when a provider answered with a promise instead of a decision. */
function isPromiseLike(value: unknown): value is Promise<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Promise<unknown>).then === 'function'
  );
}

/**
 * Anchor nodes whose href `markdownUrlTransform` rewrote from a `file:///<path>`
 * URL. Only those may render as inline code when they resolve to no project
 * file; ordinary links keep their anchor behaviour.
 */
const fileUrlAnchorNodes = new WeakSet<object>();

/**
 * True for a non-empty href that stays on this origin: a plain or root-relative
 * path, not an absolute URL and not a URL scheme. `markdownUrlTransform`
 * rewrites a `file:///<path>` link to such a path.
 */
function isLocalPathHref(href: string): boolean {
  if (!href || /^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(href)) return false;
  const rawPath = href.split(/[?#]/, 1)[0];
  return !(
    /^[a-z][a-z\d+.-]*:/i.test(rawPath) && !isBareFileLineReference(rawPath)
  );
}

function MarkdownAnchor({
  href = '',
  children,
  node,
  ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & ExtraProps) {
  const openArtifact = useContext(MarkdownArtifactOpenContext);
  const projectFolder = useContext(MarkdownProjectFolderContext);
  const file = projectFileFromHref(href, projectFolder);
  const composer = useContext(KnowledgeComposerContext);
  const knowledge = parseKnowledgeReference(href);
  const onAppLink = useContext(MarkdownAppLinkContext);
  const openInPublishedApp = useContext(MarkdownPublishedAppLinkContext);
  // A `file:///<path>` link that was rewritten to a plain path and resolves to
  // no project file renders as inline code, never as a same-origin navigation
  // to that path — even when the path is a server path, an app route or a
  // knowledge URL.
  if (!!node && fileUrlAnchorNodes.has(node) && !file && isLocalPathHref(href))
    return <code>{children}</code>;
  const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (isPlainLeftClick(event, props.download)) {
      if (openInPublishedApp?.(href)) {
        // A link to the published app opens in the App tab instead.
        event.preventDefault();
      } else if ((file && openArtifact) || (knowledge && composer)) {
        event.preventDefault();
        if (knowledge && composer)
          openKnowledgeReference(composer.projectId, knowledge);
        else if (file && openArtifact)
          openArtifact(file.path, undefined, file.source);
      } else if (!props.target || props.target === '_self') {
        // Links to the app's own routes are opened with the client-side
        // router so the board keeps its state instead of reloading the app.
        const appPath = appLinkPath(href);
        if (appPath) {
          event.preventDefault();
          // The provider may have to react to the activation itself: a link
          // to the route that is already open changes nothing in the router.
          // It may also need the user's answer first (an unsaved draft must
          // not be discarded silently) and may veto the activation, so the
          // navigation waits for its decision.
          const activation = onAppLink?.(appPath);
          const runNavigation = (handled: boolean | void) => {
            if (handled === false) return;
            void navigateToAppPath(appPath, {
              // A handled activation already asked the active preview
              // whether it may be left, so the router's blocker must not
              // ask a second time.
              ignoreBlocker: handled === true,
            });
          };
          if (isPromiseLike(activation)) {
            void activation.then(runNavigation);
          } else {
            runNavigation(activation);
          }
        }
      }
    }
    props.onClick?.(event);
  };
  return (
    <a {...props} href={href} onClick={handleClick}>
      <MarkdownLinkHrefContext.Provider value={href}>
        {children}
      </MarkdownLinkHrefContext.Provider>
    </a>
  );
}

/** Href of the link around an image, so a thumbnail can preview the original. */
const MarkdownLinkHrefContext = createContext<string | undefined>(undefined);
const IMAGE_HREF_PATTERN = /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i;

/**
 * Markdown image whose hover preview shows the linked original, if any. A click
 * opens a project file in the preview pane; other images open a full-screen
 * viewer after a touch tap, since touch has no hover.
 */
function MarkdownImage({
  src,
  alt = '',
  node: _node,
  ...props
}: React.ImgHTMLAttributes<HTMLImageElement> & ExtraProps) {
  const { t } = useTranslation('chat-parts');
  const linkHref = useContext(MarkdownLinkHrefContext);
  const openArtifact = useContext(MarkdownArtifactOpenContext);
  const projectFolder = useContext(MarkdownProjectFolderContext);
  const touchedRef = useRef(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  if (typeof src !== 'string' || !src) return <img alt={alt} {...props} />;
  const file = projectFileFromHref(src, projectFolder);
  // Agents sometimes write `/workspace/group/artifacts/...`; load the served URL.
  const imageSrc =
    (file && projectFolder && servedArtifactUrl(file, projectFolder)) || src;
  const previewSrc =
    linkHref && IMAGE_HREF_PATTERN.test(linkHref.split(/[?#]/, 1)[0])
      ? linkHref
      : imageSrc;
  const handleClick = (event: React.MouseEvent<HTMLSpanElement>) => {
    if (
      event.button !== 0 ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      // A linked image keeps the link's own behaviour.
      event.currentTarget.closest('a')
    )
      return;
    if (file && openArtifact) {
      event.preventDefault();
      openArtifact(file.path, undefined, file.source);
    } else if (touchedRef.current) {
      setViewerOpen(true);
    }
  };
  return (
    <>
      <ImageHoverPreview src={previewSrc} alt={alt}>
        <span
          className={cn(
            'inline-flex max-w-full',
            file && openArtifact && 'cursor-pointer',
          )}
          onPointerDown={(event) => {
            touchedRef.current = isTouchPointerType(event.pointerType);
          }}
          onClick={handleClick}
        >
          <SecureImage
            src={imageSrc}
            alt={alt}
            {...props}
            onLoad={(event) => {
              setFailed(false);
              props.onLoad?.(event);
            }}
            onError={(event) => {
              setFailed(true);
              props.onError?.(event);
            }}
          />
          {failed && (
            <span className="text-xs text-muted-foreground">
              {alt
                ? t('markdown.imageUnavailableAlt', { alt })
                : t('markdown.imageUnavailable')}
            </span>
          )}
        </span>
      </ImageHoverPreview>
      {viewerOpen && (
        <ImageTapViewer
          src={previewSrc}
          alt={alt}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </>
  );
}

const MarkdownProjectFolderContext = createContext<string | undefined>(
  undefined,
);

/**
 * Chat context for third-party MCP App views of conversation tool calls:
 * which project/conversation a flagged tool call belongs to, and how to move
 * its view into a workspace tab. Absent outside ChatPage conversations (e.g.
 * task chats), where flagged tool calls render without a view.
 */
export interface MarkdownMcpAppViewContextValue {
  projectId: string;
  conversationId: string;
  openInWorkspace: (
    conversationId: string,
    toolId: string,
    title: string,
  ) => void;
}
export const MarkdownMcpAppViewContext =
  createContext<MarkdownMcpAppViewContextValue | null>(null);

const ToolActivityDisplayContext = createContext<{
  display: ToolCallDisplay;
  running: boolean;
  grouped?: boolean;
  onDisclosureChange?: () => void;
}>({ display: 'expanded', running: false });

function PlanAction({
  artifactPath,
  planTitle,
  planText,
}: {
  artifactPath: string;
  planTitle?: string;
  planText?: string;
}) {
  const { t } = useTranslation('chat-parts');
  const implement = useContext(MarkdownPlanContext);
  const sendToKanban = useContext(MarkdownPlanKanbanContext);
  const openArtifact = useContext(MarkdownArtifactOpenContext);
  const [kanbanState, setKanbanState] = useState<'idle' | 'sending' | 'sent'>(
    'idle',
  );
  const handleSendToKanban = async () => {
    if (!sendToKanban || kanbanState !== 'idle') return;
    setKanbanState('sending');
    try {
      await sendToKanban({ artifactPath, planTitle, planText });
      setKanbanState('sent');
    } catch {
      setKanbanState('idle');
    }
  };
  return (
    // Translucent blue fill reads on both themes; only the border tone is theme-swapped.
    <div className="my-3 flex flex-wrap items-center gap-2 rounded-lg border border-blue-600/30 bg-blue-500/10 px-3 py-2 dark:border-blue-500/25">
      <button
        type="button"
        data-ui="plan-artifact-open"
        onClick={() => openArtifact?.(artifactPath, planText)}
        disabled={!openArtifact}
        title={openArtifact ? t('markdown.plan.openArtifact') : undefined}
        className="min-w-0 flex-1 truncate text-left text-xs text-blue-700 enabled:hover:text-blue-700 enabled:hover:underline disabled:cursor-default dark:text-blue-100/70 dark:enabled:hover:text-blue-100"
      >
        <span className="block truncate font-medium text-blue-700 dark:text-blue-100">
          {planTitle || artifactPath.split('/').at(-1)}
        </span>
        <code className="block truncate text-[10px] text-blue-700 dark:text-blue-100/50">
          {artifactPath.split('/').at(-1)}
        </code>
      </button>
      {implement && (
        <button
          type="button"
          data-ui="plan-start-implementing"
          onClick={() => implement(artifactPath)}
          // Translucent blue fill + hover read on both themes; border/text tones are theme-swapped.
          className="inline-flex items-center gap-1.5 rounded-md border border-blue-600/40 bg-blue-500/20 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-500/30 dark:border-blue-400/35 dark:text-blue-100"
        >
          <Play size={12} />
          {t('markdown.plan.startImplementing')}
        </button>
      )}
      {sendToKanban && (
        <button
          type="button"
          data-ui="plan-send-to-kanban"
          onClick={() => void handleSendToKanban()}
          disabled={kanbanState !== 'idle'}
          // Translucent blue fill + hover read on both themes; border/text tones are theme-swapped.
          className="inline-flex items-center gap-1.5 rounded-md border border-blue-600/40 bg-blue-500/20 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-500/30 disabled:cursor-default disabled:opacity-70 dark:border-blue-400/35 dark:text-blue-100"
        >
          {kanbanState === 'sending' ? (
            <Loader2 size={12} className="animate-spin" />
          ) : kanbanState === 'sent' ? (
            <Check size={12} />
          ) : (
            <Columns3 size={12} />
          )}
          {kanbanState === 'sent'
            ? t('markdown.plan.sentToKanban')
            : t('markdown.plan.sendToKanban')}
        </button>
      )}
    </div>
  );
}

function extractText(node: React.ReactNode): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (React.isValidElement(node)) {
    return extractText((node.props as { children?: React.ReactNode }).children);
  }
  return '';
}

/**
 * Extract a leading YAML / TOML frontmatter block from a markdown string.
 *
 * The fence must be at the very top of the file (after an optional BOM and
 * leading whitespace). `---` opens YAML, `+++` opens TOML. We return the raw
 * frontmatter body, the fence marker used (so callers can pick a parser),
 * and the remaining markdown — by default we render the metadata as a small
 * key/value table above the body, which keeps the data visible without the
 * visual mess of `---`/hr + key/value paragraphs that GFM produces otherwise.
 *
 * If the file has no frontmatter (or the opening fence has no matching close)
 * we return the input untouched and `frontmatter` null, so the caller doesn't
 * need to branch on the presence of metadata.
 */
function extractFrontmatter(input: string): {
  frontmatter: string | null;
  format: 'yaml' | 'toml' | null;
  body: string;
} {
  // Tolerate a UTF-8 BOM so detection is robust against hand-edited files
  // saved by tools that prepend one.
  const text = input.replace(/^﻿/, '');
  // The body group handles the empty-body case (`---\n---\n…`) by allowing
  // either nothing OR a non-newline leading char before the lazy match.
  // `\1` back-references the matched opener so `---` opens YAML and `+++`
  // opens TOML with their own closing fence (no cross-matching).
  const m = text.match(
    /^\s*(---|\+\+\+)[ \t]*\r?\n(?:([^\n][\s\S]*?)?\r?\n|)\1[ \t]*(?:\r?\n|$)/,
  );
  if (!m) return { frontmatter: null, format: null, body: text };
  const format = m[1] === '+++' ? 'toml' : 'yaml';
  const frontmatter = m[2] ?? '';
  // A leading `---` that holds no `key: value` rows is ordinary text (e.g. a
  // message starting with a rule); stripping it would drop that text.
  const rows =
    format === 'toml'
      ? parseTomlFrontmatter(frontmatter)
      : parseYamlFrontmatter(frontmatter);
  if (rows.length === 0) return { frontmatter: null, format: null, body: text };
  return { frontmatter, format, body: text.slice(m[0].length) };
}

/**
 * Minimal YAML frontmatter parser.
 *
 * Returns an array of `{ key, value }` preserving the original order of
 * appearance. Supports the shapes that show up in markdown docs in practice:
 *   - `key: value` (string)
 *   - `key: "quoted"` / `key: 'quoted'` (string with quotes stripped)
 *   - `key:` (null)
 *   - `key: [a, b]` / `key: [a, b,]` (inline flow array → joined string)
 *   - `key:` followed by indented list items → joined string
 *
 * We deliberately do not pull in a YAML library: frontmatter is short,
 * the shape we render is a flat key/value table, and the only "complex"
 * values we encounter are arrays (e.g. tags) that join cleanly into a
 * comma-separated string. Anything we don't understand falls through as
 * the raw value text so the user can still read it.
 */
function parseYamlFrontmatter(raw: string): { key: string; value: string }[] {
  const lines = raw.split(/\r?\n/);
  const out: { key: string; value: string }[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Skip blank lines and comment lines so the table stays uncluttered.
    if (!line.trim() || line.trim().startsWith('#')) {
      i++;
      continue;
    }
    const m = line.match(/^([A-Za-z_][\w.\-]*)\s*:\s*(.*)$/);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1];
    const tail = m[2].trim();

    // Inline flow array: `key: [a, b, c]`
    if (tail.startsWith('[') && tail.endsWith(']')) {
      const inner = tail.slice(1, -1).trim();
      const items = inner
        ? inner.split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        : [];
      out.push({ key, value: items.join(', ') });
      i++;
      continue;
    }

    // Empty value → null marker (or a block scalar marker)
    if (tail === '' || tail === '|' || tail === '>') {
      // Folded / literal scalars and nested mappings: collect indented
      // continuation lines into a single value. We stop as soon as the
      // indent drops back to the top-level key column. YAML sequence
      // entries (`  - alice`) keep their dash-stripped value so the
      // user sees a flat comma-free list rather than raw `- alice`.
      const parts: string[] = [];
      i++;
      while (i < lines.length) {
        const next = lines[i];
        if (!next.trim()) {
          parts.push('');
          i++;
          continue;
        }
        if (!next.startsWith(' ') && !next.startsWith('\t')) break;
        const stripped = next.trim().replace(/^-\s+/, '');
        parts.push(stripped);
        i++;
      }
      if (parts.length) {
        out.push({ key, value: parts.join('\n') });
      } else {
        out.push({ key, value: '' });
      }
      continue;
    }

    // Quoted scalar
    const qm = tail.match(/^(['"])(.*)\1$/);
    out.push({ key, value: qm ? qm[2] : tail });
    i++;
  }
  return out;
}

/** TOML frontmatter shares the same `key = "value"` shape, parsed the same way. */
function parseTomlFrontmatter(raw: string): { key: string; value: string }[] {
  const lines = raw.split(/\r?\n/);
  const out: { key: string; value: string }[] = [];
  for (const line of lines) {
    const m = line.match(/^([A-Za-z_][\w.\-]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const key = m[1];
    const tail = m[2];
    // Strip surrounding quotes; arrays render as `["a", "b"]` which we keep
    // raw — the user can still read it, and stripping quotes uniformly is
    // simpler than parsing TOML flow arrays.
    const qm = tail.match(/^(['"])(.*)\1$/);
    out.push({ key, value: qm ? qm[2] : tail });
  }
  return out;
}

// -- QuestionCard types --

interface QuestionOption {
  label?: string;
  description?: string;
  /** Mockup or snippet shown beside the option list. */
  preview?: string;
}

interface Question {
  id?: string;
  question?: string;
  header?: string;
  options?: QuestionOption[];
  multiSelect?: boolean;
}

interface QuestionData {
  questions: Question[];
  codexRequestId?: string;
}

/**
 * Restore an answered form from its stored answers. A value equal to an option
 * label marks that option (single-select) or checkbox (multi-select); any
 * other value is the typed answer of its question.
 */
function restoreStoredAnswers(
  questions: Question[],
  stored: QuestionAnswers,
): { selections: Record<number, string>; picks: Record<number, string[]> } {
  const selections: Record<number, string> = {};
  const picks: Record<number, string[]> = {};
  questions.forEach((question, index) => {
    const values = question.id ? stored[question.id]?.answers : undefined;
    if (!Array.isArray(values) || !values.length) return;
    const labels = new Set((question.options ?? []).map((o) => o.label ?? ''));
    if (question.multiSelect) {
      const checked = values.filter((value) => labels.has(value));
      const typed = values.find((value) => !labels.has(value));
      if (checked.length) picks[index] = checked;
      if (typed !== undefined) selections[index] = `__custom__:${typed}`;
    } else {
      selections[index] = labels.has(values[0])
        ? values[0]
        : `__custom__:${values[0]}`;
    }
  });
  return { selections, picks };
}

// -- QuestionCard component --

function QuestionCard({ data }: { data: QuestionData }) {
  const { t } = useTranslation('chat-parts');
  const outerSend = useContext(MarkdownSendContext);
  const outerAnswer = useContext(MarkdownAnswerContext);
  const answersByRequestId = useContext(MarkdownAnswersByRequestIdContext);
  const storedAnswer = data.codexRequestId
    ? answersByRequestId?.get(data.codexRequestId)
    : undefined;
  // A stored answer closes the form wherever it renders, so it cannot be
  // submitted a second time while the agent works on with the first answer.
  const answer = storedAnswer ?? outerAnswer;
  const sendMessage = storedAnswer ? null : outerSend;
  const answerText = answer?.text ?? null;

  // Restore a card that is already answered (sendMessage is null) from the user's answer.
  // A line names its question's header, so questions with different headers match
  // independently of line order. Questions that share a header are told apart by order: the
  // lines are written in question order (picks line, then the label or typed line; an
  // unanswered question adds none), so each header group gets the in-order assignment that
  // explains the most lines. A line is used by at most one question.
  const { initialSelections, initialPicks } = useMemo(() => {
    const sel: Record<number, string> = {};
    const picked: Record<number, string[]> = {};
    if (!answerText || sendMessage) {
      return { initialSelections: sel, initialPicks: picked };
    }
    if (answer?.answers) {
      const stored = restoreStoredAnswers(data.questions, answer.answers);
      if (
        Object.keys(stored.selections).length +
          Object.keys(stored.picks).length >
        0
      ) {
        return {
          initialSelections: stored.selections,
          initialPicks: stored.picks,
        };
      }
    }
    // Raw lines: a label may end in a space, which the stored picks line keeps.
    const lines = answerText.split('\n');
    const qs = data.questions;
    type Plan = { n: number; apply: () => void };
    const matchers = (q: Question, shared: boolean) => {
      const prefix = q.header ? `${q.header}: ` : '';
      const customPrefix = q.header ? `[${q.header}] (custom): ` : '(custom): ';
      const labels = (q.options ?? []).map((opt) => opt.label ?? '');
      const custom = (line: string) =>
        line.startsWith(customPrefix) ? line.slice(customPrefix.length) : '';
      // The whole list must be option labels joined by ", " (a label may contain ", ").
      // The stored message is end-trimmed, so the final label may have lost a trailing
      // space: accept it when its end-trimmed form equals the remaining text. A complete
      // exact parse wins over any trimmed fallback, so a label containing ", " is
      // preferred over splitting the list and trimming its final item.
      const parseLabels = (rest: string): string[] | undefined => {
        const parse = (
          rest: string,
          allowTrimmed: boolean,
        ): string[] | undefined => {
          if (!rest) return [];
          for (const label of labels) {
            if (!label) continue;
            if (
              rest === label ||
              (allowTrimmed && rest.trimEnd() === label.trimEnd())
            )
              return [label];
            if (rest.startsWith(`${label}, `)) {
              const tail = parse(rest.slice(label.length + 2), allowTrimmed);
              if (tail) return [label, ...tail];
            }
          }
          return undefined;
        };
        return parse(rest, false) ?? parse(rest, true);
      };
      // Only whole-label lines count; every label named in the line is checked, so a
      // label containing ", " keeps marking its parts as before. The stored message
      // is end-trimmed, so only the final label of the list may have lost a trailing
      // space: accept a label's trimmed form only when it is that final item.
      const picks = (line: string) => {
        if (!q.multiSelect || !line.startsWith(prefix)) return [];
        const payload = line.slice(prefix.length);
        const parsed = parseLabels(payload);
        if (!payload || (shared && !parsed)) return [];
        const listed = `, ${payload}, `;
        const finalLabel = parsed?.[parsed.length - 1];
        return labels.filter(
          (l) =>
            l &&
            (listed.includes(`, ${l}, `) ||
              (l === finalLabel && payload.endsWith(l.trimEnd()))),
        );
      };
      // Options are checked in their declared order, so the first listed option wins.
      // Exact matches win over trimmed ones (the message trim may have eaten a final
      // label's trailing space), so a lookalike label is not preferred.
      const labelIn = (found: string[]) => {
        if (q.multiSelect) return undefined;
        return (
          labels.find(
            (l) =>
              l &&
              (answerText === l ||
                found.some((line) => line.trimEnd() === `${prefix}${l}`)),
          ) ??
          labels.find(
            (l) =>
              l &&
              (answerText.trimEnd() === l.trimEnd() ||
                found.some(
                  (line) => line.trimEnd() === `${prefix}${l}`.trimEnd(),
                )),
          )
        );
      };
      const label = (line: string) => labelIn([line]);
      return { custom, picks, label, labelIn, parseLabels };
    };
    const solveGroup = (group: number[]) => {
      const memo = new Map<number, Plan>();
      const solve = (k: number, li: number): Plan => {
        if (k >= group.length || li >= lines.length)
          return { n: 0, apply: () => {} };
        const key = k * (lines.length + 1) + li;
        const cached = memo.get(key);
        if (cached) return cached;
        const qi = group[k];
        const m = matchers(qs[qi], true);
        let best: Plan | undefined;
        const take = (n: number, rest: number, apply: () => void) => {
          const tail = solve(k + 1, rest);
          if (!best || n + tail.n > best.n) {
            best = {
              n: n + tail.n,
              apply: () => {
                apply();
                tail.apply();
              },
            };
          }
        };
        for (let j = li; j < lines.length; j++) {
          const line = lines[j];
          const picks = m.picks(line);
          const text = m.custom(line);
          const label = m.label(line);
          if (picks.length) {
            // The typed answer of a multi-select directly follows its picks line; try it
            // first so it wins the tie against a later question claiming that line.
            const typed = j + 1 < lines.length ? m.custom(lines[j + 1]) : '';
            if (typed) {
              take(2, j + 2, () => {
                picked[qi] = picks;
                sel[qi] = `__custom__:${typed}`;
              });
            }
            take(1, j + 1, () => (picked[qi] = picks));
          }
          if (label !== undefined) take(1, j + 1, () => (sel[qi] = label));
          if (text) take(1, j + 1, () => (sel[qi] = `__custom__:${text}`));
        }
        // Skipping the question loses ties: the earliest question explains a line first.
        const skip = solve(k + 1, li);
        if (!best || skip.n > best.n) best = skip;
        memo.set(key, best);
        return best;
      };
      if (group.length === 1) {
        // A header of its own identifies every line: match picks, label and typed text
        // independently of line order.
        const qi = group[0];
        // A missing header identifies nothing, so it keeps the whole-list check.
        const m = matchers(qs[qi], !qs[qi].header);
        const find = <T,>(fn: (line: string) => T) =>
          lines.map(fn).find((r) => (Array.isArray(r) ? r.length : r));
        // A unique header takes its first prefixed line, even when that line names no option.
        // A standalone headerless multi-select may answer with one label list spanning
        // lines (a label can contain a newline): try the whole answer before per-line.
        const pickedLabels = qs[qi].header
          ? m.picks(
              lines.find((line) => line.startsWith(`${qs[qi].header}: `)) ?? '',
            )
          : qs[qi].multiSelect && m.parseLabels(answerText)
            ? m.picks(answerText)
            : find(m.picks);
        if (pickedLabels?.length) picked[qi] = pickedLabels;
        const label = m.labelIn(lines);
        const text = find(m.custom);
        if (label) sel[qi] = label;
        else if (text) sel[qi] = `__custom__:${text}`;
        return;
      }
      solve(0, 0).apply();
    };
    const groups = new Map<string, number[]>();
    qs.forEach((q, qi) =>
      groups.set(q.header ?? '', [...(groups.get(q.header ?? '') ?? []), qi]),
    );
    groups.forEach(solveGroup);
    return { initialSelections: sel, initialPicks: picked };
  }, [answerText, answer?.answers, sendMessage, data.questions]);

  const [selections, setSelections] =
    useState<Record<number, string>>(initialSelections);
  const [picks, setPicks] = useState<Record<number, string[]>>(initialPicks);
  const [submitted, setSubmitted] = useState(
    !sendMessage &&
      Object.keys(initialSelections).length + Object.keys(initialPicks).length >
        0,
  );
  const inputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  // Per question, the option whose preview is shown (last hovered or focused).
  const [previewFocus, setPreviewFocus] = useState<Record<number, number>>({});
  const submit = useCallback(
    (
      text: string,
      selected: Record<number, string>,
      picked: Record<number, string[]> = {},
    ) => {
      const answers: Record<string, { answers: string[] }> = {};
      data.questions.forEach((question, index) => {
        const value = selected[index];
        const values = [...(picked[index] ?? [])];
        if (value !== undefined)
          values.push(
            value.startsWith('__custom__:')
              ? value.slice('__custom__:'.length)
              : value,
          );
        if (!question.id || values.length === 0) return;
        answers[question.id] = { answers: values };
      });
      const result = sendMessage?.(
        text,
        data.codexRequestId
          ? { codexRequestId: data.codexRequestId, answers }
          : undefined,
      );
      // Failed send: unlock the card, keeping selections/picks, so the user can resubmit.
      if (result && typeof result.then === 'function') {
        result.then(undefined, () => setSubmitted(false));
      }
    },
    [data.codexRequestId, data.questions, sendMessage],
  );

  // Sync selections when initialSelections changes (e.g. after refetch/remount)
  useEffect(() => {
    if (
      !sendMessage &&
      Object.keys(initialSelections).length + Object.keys(initialPicks).length >
        0
    ) {
      setSelections(initialSelections);
      setPicks(initialPicks);
      setSubmitted(true);
    }
  }, [initialSelections, initialPicks, sendMessage]);

  // A single single-choice question submits on click; anything else needs Submit.
  const isMulti =
    data.questions.length > 1 || data.questions.some((q) => q.multiSelect);

  const handleSelect = useCallback(
    (qIndex: number, label: string, header?: string) => {
      if (submitted) return;
      if (data.questions[qIndex]?.multiSelect) {
        setPicks((prev) => {
          const current = prev[qIndex] ?? [];
          return {
            ...prev,
            [qIndex]: current.includes(label)
              ? current.filter((entry) => entry !== label)
              : [...current, label],
          };
        });
        return;
      }
      if (!isMulti && sendMessage) {
        // Single question: submit immediately (existing behavior)
        setSelections((prev) => ({ ...prev, [qIndex]: label }));
        setSubmitted(true);
        const prefix = header ? `${header}: ` : '';
        submit(`${prefix}${label}`, { ...selections, [qIndex]: label });
        return;
      }
      // Multi-question: just record the selection
      setSelections((prev) => ({ ...prev, [qIndex]: label }));
    },
    [submitted, isMulti, sendMessage, selections, submit, data.questions],
  );

  const handleCustomSelect = useCallback(
    (qIndex: number, header?: string) => {
      if (submitted) return;
      const input = inputRefs.current[qIndex];
      const text = input?.value?.trim();
      if (!text) return;
      const answer = header
        ? `[${header}] (custom): ${text}`
        : `(custom): ${text}`;
      if (!isMulti && sendMessage) {
        setSelections((prev) => ({ ...prev, [qIndex]: `__custom__` }));
        setSubmitted(true);
        submit(answer, { ...selections, [qIndex]: `__custom__:${text}` });
        return;
      }
      setSelections((prev) => ({ ...prev, [qIndex]: `__custom__:${text}` }));
    },
    [submitted, isMulti, sendMessage, selections, submit],
  );

  // Real-time custom-input tracking: when the user types in the free-text
  // answer, immediately mark this question's selection as the custom value so
  // any previously-picked option visually deselects and the input becomes the
  // active selection. Emptying the input clears the selection. This avoids
  // requiring the user to press Enter or the inline send button to record
  // their custom answer in multi-question forms.
  const handleCustomInput = useCallback(
    (qIndex: number, value: string) => {
      if (submitted) return;
      const trimmed = value.trim();
      setSelections((prev) => {
        if (!trimmed) {
          // Drop the selection only if it was the custom one — leaves an
          // explicit option pick (re-clicked after starting to type) intact.
          const existing = prev[qIndex];
          if (existing?.startsWith('__custom__')) {
            const next = { ...prev };
            delete next[qIndex];
            return next;
          }
          return prev;
        }
        return { ...prev, [qIndex]: `__custom__:${trimmed}` };
      });
    },
    [submitted],
  );

  const handleSubmitAll = useCallback(() => {
    if (submitted || !sendMessage) return;
    // Build a single message with all answers
    const parts: string[] = [];
    for (let qi = 0; qi < data.questions.length; qi++) {
      const q = data.questions[qi];
      const sel = selections[qi];
      if (picks[qi]?.length) {
        const prefix = q.header ? `${q.header}: ` : '';
        parts.push(`${prefix}${picks[qi].join(', ')}`);
      }
      if (sel === undefined) continue;
      if (sel.startsWith('__custom__:')) {
        const customText = sel.slice('__custom__:'.length);
        const prefix = q.header ? `[${q.header}] ` : '';
        parts.push(`${prefix}(custom): ${customText}`);
      } else {
        const prefix = q.header ? `${q.header}: ` : '';
        parts.push(`${prefix}${sel}`);
      }
    }
    if (parts.length === 0) return;
    setSubmitted(true);
    submit(parts.join('\n'), selections, picks);
  }, [submitted, sendMessage, selections, picks, data.questions, submit]);

  const answeredCount = data.questions.filter(
    (_q, qi) => selections[qi] !== undefined || (picks[qi]?.length ?? 0) > 0,
  ).length;
  const totalQuestions = data.questions.length;

  return (
    <div
      data-ui="ask-user-question-card"
      data-codex-request-id={data.codexRequestId}
      className="flex flex-col gap-3 my-2"
    >
      {data.questions.map((q, qi) => {
        // Picking one option in a multi-select question leaves the others live.
        const hasSelection = !q.multiSelect && selections[qi] !== undefined;
        const isDisabled = submitted;
        return (
          <div
            key={qi}
            className="rounded-lg border border-black/10 bg-black/[0.03] p-3 dark:border-white/10 dark:bg-white/[0.03]"
          >
            {q.header && (
              <p className="text-[10px] font-semibold text-black/60 uppercase tracking-wider mb-1 dark:text-white/40">
                {q.header}
              </p>
            )}
            {q.question && <QuestionMarkdown>{q.question}</QuestionMarkdown>}
            {q.options &&
              q.options.length > 0 &&
              (() => {
                const options = q.options;
                const hasPreview = options.some((opt) => opt.preview);
                const selectedIndex = options.findIndex(
                  (opt) => opt.label === selections[qi],
                );
                const shownIndex =
                  previewFocus[qi] ??
                  (selectedIndex >= 0
                    ? selectedIndex
                    : Math.max(
                        0,
                        options.findIndex((opt) => opt.preview),
                      ));
                const showPreview = (oi: number) => {
                  if (hasPreview)
                    setPreviewFocus((prev) =>
                      prev[qi] === oi ? prev : { ...prev, [qi]: oi },
                    );
                };
                const list = (
                  <div className="flex flex-col gap-1.5">
                    {options.map((opt, oi) => {
                      const rawSel = selections[qi];
                      const isSelected = q.multiSelect
                        ? (picks[qi] ?? []).includes(opt.label ?? '')
                        : rawSel === opt.label;
                      return (
                        <button
                          key={oi}
                          type="button"
                          onMouseEnter={() => showPreview(oi)}
                          onFocus={() => showPreview(oi)}
                          data-preview-shown={
                            hasPreview && oi === shownIndex ? 'true' : undefined
                          }
                          onClick={() =>
                            handleSelect(qi, opt.label || '', q.header)
                          }
                          aria-pressed={q.multiSelect ? isSelected : undefined}
                          disabled={isDisabled || !sendMessage}
                          className={cn(
                            'text-left px-3 py-2 rounded-md text-sm transition-colors border',
                            isSelected
                              ? 'bg-blue-500/20 border-blue-600/50 text-blue-700 dark:border-blue-500/40 dark:text-blue-200'
                              : isDisabled
                                ? 'bg-black/[0.02] border-transparent text-black/25 cursor-not-allowed dark:bg-white/[0.02] dark:text-white/25'
                                : hasSelection
                                  ? 'bg-black/[0.02] border-transparent text-black/60 dark:bg-white/[0.02] dark:text-white/40'
                                  : 'bg-black/5 border-transparent hover:bg-black/10 hover:border-black/20 text-black/80 dark:bg-white/5 dark:hover:bg-white/10 dark:hover:border-white/20 dark:text-white/80',
                            !sendMessage && !isDisabled && 'cursor-default',
                          )}
                        >
                          <span className="font-medium">
                            {q.multiSelect && (
                              <span
                                aria-hidden="true"
                                className={cn(
                                  'mr-2 inline-flex size-3.5 translate-y-0.5 items-center justify-center rounded-sm border',
                                  isSelected
                                    ? // Translucent blue fill reads on both themes; only the border tone is theme-swapped.
                                      'border-blue-600 bg-blue-500/40 dark:border-blue-400'
                                    : 'border-black/30 dark:border-white/30',
                                )}
                              >
                                {isSelected && <Check size={10} />}
                              </span>
                            )}
                            {opt.label}
                          </span>
                          {opt.description && (
                            <span className="block text-xs text-black/60 mt-0.5 dark:text-white/40">
                              {opt.description}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
                if (!hasPreview) return list;
                return (
                  <div className="@container">
                    <div
                      data-ui="ask-user-question-preview-layout"
                      className="grid gap-2 @lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
                    >
                      {list}
                      {/* Every preview occupies the same cell so the panel keeps
                        the size of the largest one. A resize on hover would
                        shift the chat under the pointer and re-trigger hover. */}
                      <div
                        data-ui="ask-user-question-option-preview"
                        className="grid min-h-16 max-h-96 overflow-auto rounded-md border border-black/10 bg-black/5 p-2.5 dark:border-white/10 dark:bg-black/30"
                      >
                        {options.map((opt, oi) => (
                          <pre
                            key={oi}
                            aria-hidden={oi !== shownIndex}
                            className={cn(
                              'm-0 [grid-area:1/1] font-mono text-xs leading-relaxed whitespace-pre',
                              opt.preview
                                ? 'text-black/80 dark:text-white/80'
                                : 'text-black/30 dark:text-white/30',
                              oi !== shownIndex && 'invisible',
                            )}
                          >
                            {opt.preview || t('markdown.question.noPreview')}
                          </pre>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })()}
            {/* Restored typed answer of an already answered card */}
            {!sendMessage && selections[qi]?.startsWith('__custom__:') && (
              <p
                data-ui="ask-user-question-custom-answer"
                className="mt-2 text-sm text-blue-700 dark:text-blue-200"
              >
                {selections[qi].slice('__custom__:'.length)}
              </p>
            )}
            {/* Free-text custom answer */}
            {sendMessage &&
              (() => {
                const customActive =
                  selections[qi]?.startsWith('__custom__') ?? false;
                return (
                  <div
                    className={cn(
                      'flex items-center gap-1.5 mt-2',
                      isDisabled && 'opacity-30 pointer-events-none',
                    )}
                  >
                    <Input
                      compact
                      ref={(el) => {
                        inputRefs.current[qi] = el;
                      }}
                      type="text"
                      placeholder={t('markdown.question.customPlaceholder')}
                      disabled={isDisabled}
                      onInput={(e) =>
                        handleCustomInput(
                          qi,
                          (e.target as HTMLInputElement).value,
                        )
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleCustomSelect(qi, q.header);
                        }
                      }}
                      className={cn(
                        'flex-1',
                        customActive && 'text-blue-700 dark:text-blue-200',
                      )}
                    />
                    {/* Inline send button only in single-question mode — in multi
                      mode, the bottom Submit button handles dispatch. */}
                    {!isMulti && (
                      <button
                        type="button"
                        onClick={() => handleCustomSelect(qi, q.header)}
                        disabled={isDisabled}
                        className="flex size-8 shrink-0 items-center justify-center rounded-md bg-black/5 hover:bg-black/10 text-black/50 hover:text-black/80 transition-colors disabled:cursor-not-allowed dark:bg-white/5 dark:hover:bg-white/10 dark:text-white/50 dark:hover:text-white/80"
                        aria-label={t('markdown.question.sendCustom')}
                      >
                        <Send size={12} />
                      </button>
                    )}
                  </div>
                );
              })()}
          </div>
        );
      })}
      {/* Submit button for multi-question forms */}
      {isMulti && sendMessage && !submitted && (
        <button
          type="button"
          onClick={handleSubmitAll}
          disabled={answeredCount === 0}
          className={cn(
            'flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium transition-colors',
            answeredCount > 0
              ? // Translucent blue fill + hover read on both themes; border/text tones are theme-swapped.
                'bg-blue-500/20 border border-blue-600/50 text-blue-700 hover:bg-blue-500/30 dark:border-blue-500/40 dark:text-blue-200'
              : 'bg-black/5 border border-black/10 text-black/25 cursor-not-allowed dark:bg-white/5 dark:border-white/10 dark:text-white/25',
          )}
        >
          <Send size={14} />
          {t('markdown.question.submit')}{' '}
          {answeredCount > 0 && totalQuestions > 1
            ? `(${answeredCount}/${totalQuestions})`
            : ''}
        </button>
      )}
    </div>
  );
}

type ToolActivityMarkerKind = 'request' | 'result' | 'error';
type ToolActivityKind = ToolActivityMarkerKind | 'tool-error';
interface ToolActivityMarker {
  kind: ToolActivityMarkerKind;
  toolId?: string;
  /** `mcp-app="1"`: the result marker of a call with an MCP App view. */
  mcpApp?: boolean;
}

interface MarkdownAstNode {
  type: string;
  value?: string;
  children?: MarkdownAstNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, string>;
  };
}

function markdownAstText(node: MarkdownAstNode | undefined): string {
  if (!node) return '';
  if (typeof node.value === 'string') return node.value;
  return (node.children ?? []).map(markdownAstText).join('');
}

function createRemarkToolActivity(groupToolActivity: boolean) {
  return function remarkToolActivity() {
    return (tree: MarkdownAstNode) => {
      let pendingMarker: ToolActivityMarker | undefined;
      let previousAllowsImplicitResult = false;
      const children = (tree.children ?? []).filter((node) => {
        if (node.type === 'html' && typeof node.value === 'string') {
          const marker = node.value
            .trim()
            .match(
              /^<!--\s*carapa-tool:(request|result|error)(?:\s+tool-id="([^"]+)")?(?:\s+mcp-app="(1)")?\s*-->$/,
            );
          if (marker) {
            pendingMarker = {
              kind: marker[1] as ToolActivityMarkerKind,
              toolId: marker[2],
              mcpApp: marker[1] === 'result' && marker[3] === '1',
            };
            previousAllowsImplicitResult = false;
            return false;
          }
        }

        if (node.type !== 'blockquote') {
          pendingMarker = undefined;
          previousAllowsImplicitResult = false;
          return true;
        }

        const paragraph = node.children?.find(
          (child) => child.type === 'paragraph',
        );
        const first = paragraph?.children?.[0];
        const rawLabel =
          first?.type === 'strong' ? markdownAstText(first).trim() : '';
        const label = rawLabel.replace(/:\s*$/, '').trim();
        // Server projections that still emit a request without a marker:
        // raw sandbox `call` events (transcript-store.ts) and an
        // AskUserQuestion without questions (agent-display.ts).
        const legacyRequest =
          !rawLabel.endsWith(':') &&
          /^(Using tool:\s+.+|Question)$/i.test(label);
        const toolFailure =
          /^Bash failed$/i.test(label) ||
          (first?.type === 'text' && first.value?.startsWith('⚠️'));

        const explicitMarker = pendingMarker;
        const explicitKind = explicitMarker?.kind;
        let kind: ToolActivityKind | undefined =
          explicitKind === 'error'
            ? explicitMarker?.toolId || toolFailure
              ? 'tool-error'
              : 'error'
            : explicitKind;
        pendingMarker = undefined;
        if (!kind) {
          if (/^Bash failed$/i.test(label)) kind = 'tool-error';
          else if (/^(Error|Turn failed)$/i.test(label)) kind = 'error';
          else if (/^Tool Result$/i.test(label)) kind = 'result';
          else if (legacyRequest) kind = 'request';
          else if (toolFailure) kind = 'tool-error';
          else if (previousAllowsImplicitResult && first?.type !== 'em')
            kind = 'result';
        }

        if (kind) {
          node.data = {
            ...node.data,
            hProperties: {
              ...node.data?.hProperties,
              'data-tool-activity-kind': kind,
              ...(explicitMarker?.toolId
                ? { 'data-tool-call-id': explicitMarker.toolId }
                : {}),
              ...(explicitMarker?.mcpApp ? { 'data-mcp-app': '1' } : {}),
            },
          };
        }
        // Marker-bearing events have authoritative provenance. In particular,
        // an outputless OMP/Codex command may be followed immediately by a
        // reasoning blockquote; treating that quote as an implicit result
        // presents the model's thinking as command output. Keep positional
        // result inference only for the unmarked request shapes the server
        // still emits (`Using tool:` and `Question`).
        previousAllowsImplicitResult =
          kind === 'request' && explicitKind === undefined && legacyRequest;
        return true;
      });

      const resultsByToolId = new Map<
        string,
        { node: MarkdownAstNode; index: number }
      >();
      for (const [index, node] of children.entries()) {
        const kind = node.data?.hProperties?.['data-tool-activity-kind'];
        const toolId = node.data?.hProperties?.['data-tool-call-id'];
        if (
          toolId &&
          (kind === 'result' || kind === 'tool-error') &&
          !resultsByToolId.has(toolId)
        ) {
          resultsByToolId.set(toolId, { node, index });
        }
      }

      const consumedResults = new Set<MarkdownAstNode>();
      const pairedChildren: MarkdownAstNode[] = [];
      for (let index = 0; index < children.length; index += 1) {
        const request = children[index];
        const requestKind =
          request.data?.hProperties?.['data-tool-activity-kind'];
        const toolId = request.data?.hProperties?.['data-tool-call-id'];
        const identifiedResult = toolId
          ? resultsByToolId.get(toolId)
          : undefined;
        const ownedResult =
          identifiedResult && identifiedResult.index > index
            ? identifiedResult.node
            : undefined;
        const result = toolId ? ownedResult : children[index + 1];
        const resultKind =
          result?.data?.hProperties?.['data-tool-activity-kind'];
        if (
          requestKind === 'request' &&
          result &&
          (resultKind === 'result' || resultKind === 'tool-error')
        ) {
          pairedChildren.push({
            type: 'toolCall',
            children: [request, result],
            data: {
              hName: 'tool-call',
              hProperties: {
                'data-tool-call-failed': String(resultKind === 'tool-error'),
                ...(toolId ? { 'data-tool-call-id': toolId } : {}),
                ...(result?.data?.hProperties?.['data-mcp-app'] === '1'
                  ? { 'data-mcp-app': '1' }
                  : {}),
              },
            },
          });
          if (ownedResult) consumedResults.add(ownedResult);
          else index += 1;
          continue;
        }
        if (consumedResults.has(request)) continue;
        pairedChildren.push(request);
      }

      // The app views of the flagged calls, placed after the call (or after its
      // activity group), outside the collapsible details. ReactMarkdown keys
      // sibling elements by tag name and occurrence, so a block per call would
      // swap or remount frames when parallel calls complete out of order. One
      // container per call/group, emitted even while no call is flagged yet,
      // keeps its occurrence index fixed; `McpAppBlocks` keys the frames by
      // tool id.
      const mcpAppBlocksOf = (nodes: MarkdownAstNode[]): MarkdownAstNode[] => [
        {
          type: 'mcpAppBlocks',
          data: {
            hName: 'mcp-app-blocks',
            hProperties: {
              'data-tool-call-ids': JSON.stringify(
                nodes.flatMap((node) => {
                  const props = node.data?.hProperties;
                  const toolId = props?.['data-tool-call-id'];
                  return node.type === 'toolCall' &&
                    props?.['data-mcp-app'] === '1' &&
                    toolId
                    ? [toolId]
                    : [];
                }),
              ),
            },
          },
        },
      ];

      if (!groupToolActivity) {
        tree.children = pairedChildren.flatMap((node) => [
          node,
          ...(node.type === 'toolCall' ||
          node.data?.hProperties?.['data-tool-activity-kind'] === 'request'
            ? mcpAppBlocksOf([node])
            : []),
        ]);
        return;
      }

      const isGroupedActivity = (node: MarkdownAstNode) => {
        if (node.type === 'toolCall') return true;
        const kind = node.data?.hProperties?.['data-tool-activity-kind'];
        return kind === 'request' || kind === 'result' || kind === 'tool-error';
      };
      const toolNameOf = (node: MarkdownAstNode): string => {
        const request = node.type === 'toolCall' ? node.children?.[0] : node;
        const paragraph = request?.children?.find(
          (child) => child.type === 'paragraph',
        );
        const first = paragraph?.children?.[0];
        return first?.type === 'strong'
          ? markdownAstText(first).replace(/:\s*$/, '').trim()
          : '';
      };
      const grouped: MarkdownAstNode[] = [];
      let activityRun: MarkdownAstNode[] = [];
      const flushActivityRun = () => {
        if (activityRun.length === 0) return;
        const callCount = activityRun.filter(
          (node) =>
            node.type === 'toolCall' ||
            node.data?.hProperties?.['data-tool-activity-kind'] === 'request',
        ).length;
        const hasToolError = activityRun.some(
          (node) =>
            node.data?.hProperties?.['data-tool-activity-kind'] ===
            'tool-error',
        );
        if (callCount === 0 && !hasToolError) {
          grouped.push(...activityRun);
          activityRun = [];
          return;
        }
        const failedCount = activityRun.filter(
          (node) =>
            node.data?.hProperties?.['data-tool-call-failed'] === 'true' ||
            node.data?.hProperties?.['data-tool-activity-kind'] ===
              'tool-error',
        ).length;
        grouped.push({
          type: 'toolActivityGroup',
          children: activityRun,
          data: {
            hName: 'tool-activity-group',
            hProperties: {
              // A steering split can leave a failed result without its
              // request in this Markdown segment. Keep that orphaned result
              // inside a failed one-call accordion instead of leaking it as
              // a standalone red disclosure.
              'data-tool-call-count': String(
                Math.max(callCount, hasToolError ? 1 : 0),
              ),
              'data-failed-tool-call-count': String(failedCount),
              // One-line summary for the collapsed header: "Read, Bash ×3".
              'data-tool-names': activityRun
                .filter(
                  (node) =>
                    node.type === 'toolCall' ||
                    node.data?.hProperties?.['data-tool-activity-kind'] ===
                      'request',
                )
                .map(toolNameOf)
                .filter(Boolean)
                .join('|'),
            },
          },
        });
        grouped.push(...mcpAppBlocksOf(activityRun));
        activityRun = [];
      };

      for (const node of pairedChildren) {
        if (isGroupedActivity(node)) {
          activityRun.push(node);
          continue;
        }
        flushActivityRun();
        grouped.push(node);
      }
      flushActivityRun();
      tree.children = grouped;
    };
  };
}

interface StyledBlockquoteProps extends React.HTMLAttributes<HTMLQuoteElement> {
  'data-tool-activity-kind'?: ToolActivityKind;
}

interface ToolActivityGroupProps extends React.HTMLAttributes<HTMLDivElement> {
  'data-tool-call-count'?: string;
  'data-failed-tool-call-count'?: string;
  'data-tool-names'?: string;
}

/** "Read|Bash|Bash" -> "Read, Bash ×2" (first-seen order). */
function summarizeToolNames(names: string | undefined): string {
  if (!names) return '';
  const counts = new Map<string, number>();
  for (const name of names.split('|')) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
    .join(', ');
}

interface ToolCallProps extends React.HTMLAttributes<HTMLDivElement> {
  'data-tool-call-failed'?: string;
  'data-tool-call-id'?: string;
  'data-mcp-app'?: string;
}

function ToolCall({ children, ...props }: ToolCallProps) {
  const { t } = useTranslation('chat-parts');
  const toolActivity = useContext(ToolActivityDisplayContext);
  const [expanded, setExpanded] = useState(false);
  const childArray = React.Children.toArray(children);
  const request = childArray[0];
  const result = childArray.slice(1);

  // Long output previews at a fixed height; offer a taller view only when it
  // actually overflows (measured while the call is expanded and visible).
  const resultRef = useRef<HTMLDivElement>(null);
  const [outputOverflows, setOutputOverflows] = useState(false);
  const [outputExpanded, setOutputExpanded] = useState(false);
  useLayoutEffect(() => {
    if (!expanded) return;
    const quote = resultRef.current?.querySelector('blockquote');
    if (!quote) return;
    setOutputOverflows(
      outputExpanded || quote.scrollHeight - quote.clientHeight > 1,
    );
  }, [expanded, outputExpanded, result]);

  const disclosureMountedRef = useRef(false);
  useLayoutEffect(() => {
    if (!disclosureMountedRef.current) {
      disclosureMountedRef.current = true;
      return;
    }
    toolActivity.onDisclosureChange?.();
  }, [expanded, outputExpanded, toolActivity.onDisclosureChange]);

  const toggle = () => setExpanded((value) => !value);
  const failed = props['data-tool-call-failed'] === 'true';
  return (
    <div
      {...props}
      className={cn('relative min-w-0', props.className)}
      data-ui="tool-call"
      data-tool-call-failed={props['data-tool-call-failed']}
      data-tool-call-id={props['data-tool-call-id']}
      data-mcp-app={props['data-mcp-app']}
    >
      <div
        role="button"
        tabIndex={0}
        className="group/tool-call relative cursor-pointer rounded-md outline-none transition-colors hover:bg-muted/20 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        aria-expanded={expanded}
        aria-label={t(
          `markdown.tool.${expanded ? 'collapse' : 'expand'}${failed ? 'Failed' : ''}Result`,
        )}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          toggle();
        }}
      >
        <ToolActivityDisplayContext.Provider
          value={{ ...toolActivity, grouped: true }}
        >
          {request}
        </ToolActivityDisplayContext.Provider>
        <span
          className="pointer-events-none absolute right-3 top-3 rounded bg-background/70 p-0.5 text-muted-foreground transition-colors group-hover/tool-call:text-foreground"
          aria-hidden="true"
        >
          {expanded ? (
            <ChevronUp className="size-3.5" />
          ) : (
            <ChevronDown className="size-3.5" />
          )}
        </span>
      </div>
      <div
        ref={resultRef}
        hidden={!expanded}
        data-ui="tool-call-result"
        data-output-expanded={outputExpanded}
        className="data-[output-expanded=true]:[&_blockquote]:max-h-[60vh]"
      >
        <ToolActivityDisplayContext.Provider
          value={{ ...toolActivity, grouped: true }}
        >
          {result}
        </ToolActivityDisplayContext.Provider>
        {outputOverflows && (
          <button
            type="button"
            data-ui="tool-call-output-toggle"
            aria-expanded={outputExpanded}
            onClick={() => setOutputExpanded((value) => !value)}
            className="mx-2 mb-1.5 rounded px-1.5 py-0.5 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {outputExpanded
              ? t('markdown.tool.showLess')
              : t('markdown.tool.showMore')}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The third-party MCP App views of the flagged tool calls of one call or
 * activity group, each as its own block after it, keyed by tool id so a call
 * that completes later never remounts the frames already shown. Renders nothing
 * outside conversation chats (no context) and, inside `ToolCallAppView`, for
 * calls whose tool has no view.
 */
function McpAppBlocks(props: { 'data-tool-call-ids'?: string }) {
  const mcpAppView = useContext(MarkdownMcpAppViewContext);
  if (!mcpAppView) return null;
  let toolIds: unknown;
  try {
    toolIds = JSON.parse(props['data-tool-call-ids'] ?? '[]');
  } catch {
    return null;
  }
  if (!Array.isArray(toolIds)) return null;
  return (
    <>
      {toolIds.map((toolId) => (
        <div
          key={String(toolId)}
          data-ui="mcp-app-block"
          data-tool-call-id={String(toolId)}
          className="min-w-0"
        >
          <ToolCallAppView
            project_id={mcpAppView.projectId}
            conversation_id={mcpAppView.conversationId}
            toolId={String(toolId)}
            onOpenInWorkspace={mcpAppView.openInWorkspace}
          />
        </div>
      ))}
    </>
  );
}

function ToolActivityGroup({ children, ...props }: ToolActivityGroupProps) {
  const { t } = useTranslation('chat-parts');
  const toolActivity = useContext(ToolActivityDisplayContext);
  const [expanded, setExpanded] = useState(false);
  const callCount = Number(props['data-tool-call-count'] ?? 0);
  const failedCount = Number(props['data-failed-tool-call-count'] ?? 0);

  useLayoutEffect(() => {
    if (toolActivity.display === 'compact') setExpanded(false);
  }, [toolActivity.display]);

  const disclosureMountedRef = useRef(false);
  useLayoutEffect(() => {
    if (!disclosureMountedRef.current) {
      disclosureMountedRef.current = true;
      return;
    }
    toolActivity.onDisclosureChange?.();
  }, [expanded, toolActivity.onDisclosureChange]);

  const callLabel = t('markdown.tool.calls', {
    count: callCount,
    formatted: callCount.toLocaleString(),
  });
  const failureLabel = t('markdown.tool.failedCount', {
    count: failedCount,
    formatted: failedCount.toLocaleString(),
  });
  const accessibleLabel = t(
    expanded ? 'markdown.tool.collapseGroup' : 'markdown.tool.expandGroup',
    {
      calls: callLabel,
      failed:
        failedCount > 0
          ? t('markdown.tool.failedSuffix', { failed: failureLabel })
          : '',
    },
  );

  const namesSummary = summarizeToolNames(props['data-tool-names']);
  return (
    <div
      className="my-1.5 min-w-0 rounded-md border border-border/50 bg-muted/10"
      data-ui="tool-activity-group"
      data-tool-call-count={callCount}
      data-failed-tool-call-count={failedCount}
    >
      <button
        type="button"
        className="flex min-h-9 w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        aria-expanded={expanded}
        aria-label={accessibleLabel}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-foreground/85">{callLabel}</span>
          {namesSummary && (
            <span data-ui="tool-activity-group-names">
              {' · '}
              {namesSummary}
            </span>
          )}
        </span>
        {failedCount > 0 && (
          <span
            data-ui="tool-activity-group-failed"
            className="inline-flex shrink-0 items-center gap-1 text-[0.6875rem] font-medium uppercase tracking-wide text-red-600 dark:text-red-400"
          >
            <TriangleAlert className="size-3" aria-hidden="true" />
            {failureLabel}
          </span>
        )}
        {expanded ? (
          <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        )}
      </button>
      <div hidden={!expanded} data-ui="tool-activity-group-details">
        <ToolActivityDisplayContext.Provider
          value={{
            ...toolActivity,
            display: expanded ? 'expanded' : 'compact',
            grouped: true,
          }}
        >
          {children}
        </ToolActivityDisplayContext.Provider>
      </div>
    </div>
  );
}

// -- Styled blockquote for tool calls, bash output, thinking, errors --

function StyledBlockquote({ children, ...props }: StyledBlockquoteProps) {
  const { t } = useTranslation('chat-parts');
  const toolKind = props['data-tool-activity-kind'];
  const childArray = React.Children.toArray(children);
  let variant: 'tool' | 'error' | 'thinking' | 'output' =
    toolKind === 'error' || toolKind === 'tool-error'
      ? 'error'
      : toolKind === 'request' || toolKind === 'result'
        ? 'tool'
        : 'output';
  let sawStrong = false;
  let sawWarning = false;
  let sawEm = false;
  let strongLabel = '';

  // Inspect each paragraph's leading child to determine content type.
  // Generated tool/error blockquotes lead with <strong> or a ⚠️ string;
  // wholly emphasized prose is thinking. Common authored callout labels stay
  // generic output rather than being mistaken for agent tool activity.
  for (const child of childArray) {
    if (!React.isValidElement(child)) continue;
    const grandchildren = React.Children.toArray(
      (child.props as { children?: React.ReactNode }).children,
    );
    if (grandchildren.length === 0) continue;

    const first = grandchildren[0];
    if (React.isValidElement(first)) {
      const elType = (
        first as React.ReactElement<{ children?: React.ReactNode }>
      ).type;
      if (elType === 'strong') {
        sawStrong = true;
        strongLabel = extractText(first).replace(/:\s*$/, '').trim();
        break;
      }
      if (elType === 'em') sawEm = true;
    }
    if (typeof first === 'string' && first.startsWith('⚠️')) {
      sawWarning = true;
      variant = 'error';
      break;
    }
  }
  if (variant === 'output' && sawEm && !sawStrong && !sawWarning) {
    variant = 'thinking';
  }

  const toolActivity = useContext(ToolActivityDisplayContext);
  const [expanded, setExpanded] = useState(
    (variant === 'tool' || variant === 'error') &&
      toolActivity.display === 'expanded',
  );
  useLayoutEffect(() => {
    // Paired calls own their disclosure state. Keeping the standalone block-level
    // disclosure in sync as well causes every request/result child to report a
    // second disclosure change during display-mode switches.
    if (!toolActivity.grouped && (variant === 'tool' || variant === 'error')) {
      setExpanded(toolActivity.display === 'expanded');
    }
  }, [toolActivity.display, toolActivity.grouped, variant]);
  const disclosureMountedRef = useRef(false);
  useLayoutEffect(() => {
    if (toolActivity.grouped || (variant !== 'tool' && variant !== 'error'))
      return;
    if (!disclosureMountedRef.current) {
      disclosureMountedRef.current = true;
      return;
    }
    toolActivity.onDisclosureChange?.();
  }, [
    expanded,
    toolActivity.grouped,
    toolActivity.onDisclosureChange,
    variant,
  ]);

  const styles: Record<typeof variant, string> = {
    tool: 'bq-tool',
    error: 'bq-error',
    thinking: 'bq-thinking',
    output: 'bq-output',
  };

  const contentText = extractText(children);

  // Thinking retains its existing independent disclosure behavior.
  const thinkingRef = useRef<HTMLDivElement>(null);
  const [thinkingOverflows, setThinkingOverflows] = useState(false);
  useLayoutEffect(() => {
    if (variant !== 'thinking' || expanded) return;
    const el = thinkingRef.current;
    if (!el) return;
    const measure = () =>
      setThinkingOverflows(el.scrollHeight - el.clientHeight > 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [variant, contentText, expanded]);

  if (variant === 'thinking') {
    return (
      <div className="relative my-1.5 group/bq">
        <blockquote
          {...props}
          data-ui="agent-reasoning"
          className={cn(
            'styled-bq transition-colors',
            styles.thinking,
            props.className,
          )}
        >
          <div
            ref={thinkingRef}
            className={cn(
              '[&>p]:my-0!',
              thinkingOverflows && 'pr-6',
              !expanded && 'max-h-[2lh] overflow-hidden',
            )}
          >
            {children}
          </div>
        </blockquote>
        {thinkingOverflows && (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="absolute right-1 top-1 z-10 rounded-md border border-border/50 bg-background/50 p-1 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={
              expanded
                ? t('markdown.tool.collapseReasoning')
                : t('markdown.tool.expandReasoning')
            }
            aria-label={
              expanded
                ? t('markdown.tool.collapseReasoning')
                : t('markdown.tool.expandReasoning')
            }
            aria-expanded={expanded}
          >
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        )}
      </div>
    );
  }

  if (variant === 'tool' || variant === 'error') {
    const label =
      strongLabel ||
      (toolKind === 'result'
        ? t('markdown.tool.toolResult')
        : variant === 'error'
          ? t('markdown.tool.error')
          : t('markdown.tool.tool'));
    const normalizedLabel = strongLabel.toLowerCase();
    const status =
      variant === 'error' || /failed|error/.test(normalizedLabel)
        ? t('markdown.tool.status.failed')
        : toolKind === 'result' ||
            /result|complete|success|done/.test(normalizedLabel)
          ? t('markdown.tool.status.completed')
          : toolActivity.running
            ? t('markdown.tool.status.running')
            : t('markdown.tool.status.requested');
    const errorSummary = contentText
      .replace(strongLabel, '')
      .replace(/^\s*⚠️?\s*:?\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();

    // During a compact live render, a terminal error can arrive in a later
    // Markdown chunk than the tool activity it belongs to. Do not briefly
    // show that ungrouped red disclosure beneath the failed-call summary;
    // the canonical replay renders the complete, authoritative error.
    if (
      toolActivity.running &&
      toolActivity.display === 'compact' &&
      !toolActivity.grouped &&
      variant === 'error'
    ) {
      return null;
    }

    if (toolActivity.grouped) {
      return (
        <blockquote
          {...props}
          className={cn(
            'styled-bq mx-2 my-1 max-h-[120px] overflow-y-auto transition-colors',
            styles[variant],
            toolKind === 'result' && 'bq-tool-response',
            props.className,
          )}
          data-ui="tool-activity"
          data-tool-variant={variant}
          data-tool-kind={toolKind}
        >
          {children}
        </blockquote>
      );
    }

    // Expanded mode already exposes the original, labelled tool block. An
    // additional disclosure row repeats that label and adds accordion chrome
    // without providing another useful interaction.
    if (toolActivity.display === 'expanded') {
      return (
        <blockquote
          {...props}
          className={cn(
            'styled-bq my-1.5 max-h-[120px] overflow-y-auto transition-colors',
            styles[variant],
            toolKind === 'result' && 'bq-tool-response',
            props.className,
          )}
          data-ui="tool-activity"
          data-tool-variant={variant}
          data-tool-kind={toolKind}
        >
          {children}
        </blockquote>
      );
    }

    return (
      <div
        className="my-1.5 min-w-0 rounded-md border border-border/50 bg-muted/10"
        data-ui="tool-activity"
        data-tool-variant={variant}
        data-tool-kind={toolKind}
      >
        <button
          type="button"
          className="flex min-h-9 w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/30 hover:text-foreground"
          aria-expanded={expanded}
          aria-label={t(
            expanded
              ? 'markdown.tool.collapseActivity'
              : 'markdown.tool.expandActivity',
            { label },
          )}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="min-w-0 flex-1 truncate font-medium text-foreground/85">
            {label}
          </span>
          <span
            className="shrink-0 text-muted-foreground/50"
            aria-hidden="true"
          >
            ·
          </span>
          <span className="shrink-0 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground/80">
            {status}
          </span>
          {expanded ? (
            <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
          )}
        </button>
        {!expanded && variant === 'error' && errorSummary && (
          <p
            className="truncate border-t border-destructive/15 px-2.5 py-1.5 text-xs text-destructive/85"
            title={errorSummary}
          >
            {errorSummary}
          </p>
        )}
        <blockquote
          {...props}
          hidden={!expanded}
          data-ui="tool-activity-details"
          className={cn(
            'styled-bq m-2 mt-0 max-h-[120px] overflow-y-auto transition-colors',
            styles[variant],
            toolKind === 'result' && 'bq-tool-response',
            props.className,
          )}
        >
          {children}
        </blockquote>
      </div>
    );
  }

  const isExpandable = variant === 'output' && contentText.length > 120;
  if (isExpandable) {
    return (
      <div className="relative my-1.5 group/bq">
        <blockquote
          {...props}
          className={cn(
            'styled-bq transition-colors',
            styles.output,
            !expanded && 'max-h-[120px] overflow-hidden mask-fade-bottom',
            expanded && 'max-h-none',
            props.className,
          )}
        >
          {children}
        </blockquote>
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="absolute right-1.5 top-1.5 z-10 rounded-md border border-border/50 bg-background/50 p-1 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={
            expanded
              ? t('markdown.tool.collapseResultShort')
              : t('markdown.tool.expandResultShort')
          }
          aria-label={
            expanded
              ? t('markdown.tool.collapseResultShort')
              : t('markdown.tool.expandResultShort')
          }
          aria-expanded={expanded}
        >
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {!expanded && (
          <div
            className="absolute inset-x-0 bottom-0 flex h-8 cursor-pointer items-end justify-center pb-1"
            onClick={() => setExpanded(true)}
          />
        )}
      </div>
    );
  }

  return (
    <blockquote
      {...props}
      className={cn('styled-bq', styles.output, props.className)}
    >
      {children}
    </blockquote>
  );
}

// -- Code block with question detection --

function CopyableCodeBlock({
  children,
  interactive = true,
  ...props
}: React.HTMLAttributes<HTMLPreElement> & {
  /** False renders every fence as plain code (no question/plan/proposal/mermaid). */
  interactive?: boolean;
}) {
  const { t } = useTranslation('chat-parts');
  const [copied, setCopied] = useState(false);
  const projectFolder = useContext(MarkdownProjectFolderContext);

  const handleCopy = useCallback(() => {
    const text = extractText(children as React.ReactNode);
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  }, [children]);

  const plainCodeBlock = (
    <div className="relative group/code">
      <pre
        {...props}
        className={[props.className, 'pr-8 overflow-x-auto max-w-full']
          .filter(Boolean)
          .join(' ')}
      >
        {children}
      </pre>
      <button
        type="button"
        onClick={handleCopy}
        className="absolute top-2 right-2 p-1.5 rounded opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 transition-opacity bg-black/10 hover:bg-black/20 text-black/70 hover:text-black dark:bg-white/10 dark:hover:bg-white/20 dark:text-white/70 dark:hover:text-white"
        aria-label={t('markdown.copyCode')}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  );

  if (!interactive) return plainCodeBlock;

  // Check for askuserquestion code blocks (after all hooks to satisfy Rules of Hooks)
  const codeChild = React.Children.toArray(children).find(
    (child) =>
      React.isValidElement(child) &&
      String((child.props as { className?: string }).className || '').includes(
        'language-askuserquestion',
      ),
  );
  if (codeChild && React.isValidElement(codeChild)) {
    const jsonText = extractText(codeChild);
    try {
      const parsed = JSON.parse(jsonText) as {
        questions?: unknown;
        codexRequestId?: string;
      };
      const questions = normalizeAskUserQuestions(parsed.questions);
      if (questions) {
        return (
          <QuestionCard
            data={{ questions, codexRequestId: parsed.codexRequestId }}
          />
        );
      }
    } catch {
      // Fall through to normal code block
    }
  }

  const planChild = React.Children.toArray(children).find(
    (child) =>
      React.isValidElement(child) &&
      String((child.props as { className?: string }).className || '').includes(
        'language-carapaplan',
      ),
  );
  if (planChild && React.isValidElement(planChild)) {
    try {
      const parsed = JSON.parse(extractText(planChild)) as {
        artifactPath?: string;
        planTitle?: string;
        planText?: string;
      };
      if (parsed.artifactPath?.startsWith('artifacts/plans/')) {
        return (
          <PlanAction
            artifactPath={parsed.artifactPath}
            planTitle={parsed.planTitle}
            planText={parsed.planText}
          />
        );
      }
    } catch {
      // Fall through to a normal code block for malformed metadata.
    }
  }

  // A proposal fence names a stored proposal by id only; the card loads the
  // server's record and falls back to this plain block for an unknown id.
  const proposalChild = React.Children.toArray(children).find(
    (child) =>
      React.isValidElement(child) &&
      String((child.props as { className?: string }).className || '').includes(
        'language-carapaproposal',
      ),
  );
  if (proposalChild && React.isValidElement(proposalChild) && projectFolder) {
    try {
      const parsed = JSON.parse(extractText(proposalChild)) as { id?: unknown };
      if (typeof parsed.id === 'string' && parsed.id) {
        return (
          <ProposalFence
            projectId={projectFolder}
            proposalId={parsed.id}
            fallback={plainCodeBlock}
          />
        );
      }
    } catch {
      // Malformed metadata stays a normal code block.
    }
  }

  // Check for fenced ```mermaid blocks. We hand the raw text to MermaidBlock
  // and skip the syntax-highlighted code view — a mermaid diagram rendered
  // as syntax-highlighted plaintext isn't useful, and mermaid will mutate
  // the `<pre class="mermaid">` MermaidBlock passes through.
  const mermaidChild = React.Children.toArray(children).find(
    (child) =>
      React.isValidElement(child) &&
      String((child.props as { className?: string }).className || '').includes(
        'language-mermaid',
      ),
  );
  if (mermaidChild && React.isValidElement(mermaidChild)) {
    const mermaidCode = extractText(mermaidChild);
    // Key by code: mermaid mutates the <pre> in place (data-processed) and
    // the error branch drops it, so a changed diagram needs a fresh instance.
    return <MermaidBlock key={mermaidCode} code={mermaidCode} />;
  }

  return plainCodeBlock;
}

function TableWrapper({
  children,
  ...props
}: React.HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="table-wrapper">
      <table {...props}>{children}</table>
    </div>
  );
}

/** Inner block lets the cell's text be capped at `.table-cell-content`'s max-width. */
function tableCell(Tag: 'th' | 'td') {
  return function TableCell({
    children,
    node: _node,
    ...props
  }: React.HTMLAttributes<HTMLTableCellElement> & { node?: unknown }) {
    return (
      <Tag {...props}>
        <div className="table-cell-content">{children}</div>
      </Tag>
    );
  };
}

const MERMAID_RENDER_DEBOUNCE_MS = 300;

/**
 * Render a fenced ```mermaid block as a live diagram via the mermaid
 * library. The library is dynamically imported on first mermaid block we
 * see so users who never read mermaid-marked files don't pay the ~600KB
 * cost. Mermaid mutates the DOM element in-place after we hand it a
 * `<pre class="mermaid">`, so we just mount that and let the import
 * resolve.
 *
 * Errors fall back to the source text rendered as a plain code block —
 * mermaid's parser is strict and a typo in the diagram shouldn't kill
 * the whole markdown render.
 */
function MermaidBlock({ code }: { code: string }) {
  const { t } = useTranslation('chat-parts');
  const preRef = useRef<HTMLPreElement>(null);
  const { resolvedTheme } = useTheme();
  const [status, setStatus] = useState<'pending' | 'rendered' | 'error'>(
    'pending',
  );
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    const el = preRef.current;
    if (!el) return;
    let cancelled = false;
    // Debounce so rapid streaming deltas only render the settled code; the
    // source text stays visible in the <pre> while pending.
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const mermaidMod = await import('mermaid');
          if (cancelled) return;
          // mermaid's default export is the API namespace on modern builds.
          const mermaid = (mermaidMod.default ?? mermaidMod) as {
            initialize: (config: Record<string, unknown>) => void;
            run: (opts: { nodes: HTMLElement[] }) => Promise<void>;
            parse: (text: string) => Promise<{ diagramType: string }>;
          };
          // `securityLevel: 'loose'` would allow clickable links inside nodes;
          // for our preview use case (read-only display, no user-supplied
          // links rendered) keep the default 'strict'. The diagram theme
          // follows the resolved app theme, like the hljs code blocks.
          mermaid.initialize({
            startOnLoad: false,
            theme: resolvedTheme === 'dark' ? 'dark' : 'default',
            securityLevel: 'strict',
            fontFamily: 'inherit',
          });
          // Use parse() for syntax validation up front so we can fall back
          // to a code block on a bad diagram instead of letting mermaid
          // throw an uncaught promise rejection.
          await mermaid.parse(code);
          if (cancelled) return;
          // Mermaid writes its SVG into the element we hand it. Using the
          // array form lets us control which element is mutated.
          await mermaid.run({ nodes: [el] });
          if (!cancelled) setStatus('rendered');
        } catch (err) {
          if (cancelled) return;
          setStatus('error');
          setErrorText(err instanceof Error ? err.message : String(err));
        }
      })();
    }, MERMAID_RENDER_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, resolvedTheme]);

  if (status === 'error') {
    // Surface the source + error so the user can fix the diagram.
    return (
      // Translucent yellow fill reads on both themes; only the border tone is theme-swapped.
      <div className="rounded-md border border-yellow-600/40 bg-yellow-500/10 p-3 my-2 dark:border-yellow-500/40">
        <div className="text-[11px] uppercase tracking-wide text-yellow-800 mb-1.5 dark:text-yellow-300/80">
          {t('markdown.mermaidFailed')}
        </div>
        <pre className="text-[12px] leading-relaxed font-mono whitespace-pre-wrap break-words m-0">
          {code}
        </pre>
        {errorText && (
          <div className="mt-2 text-[11px] text-yellow-800 font-mono dark:text-yellow-200/80">
            {errorText}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="my-2 rounded-md border border-border bg-black/[0.02] dark:bg-white/[0.02] p-3 overflow-auto flex justify-center">
      {/* Mermaid reads the text content of any element with class="mermaid"
        and replaces it with the rendered SVG. We keep the text in the DOM
        until the run() call rewrites it so the user briefly sees the
        source instead of an empty box. The key remounts the element on a
        theme change so mermaid re-renders the diagram instead of reusing
        the already-processed (data-processed) element. */}
      <pre
        key={resolvedTheme}
        ref={preRef}
        className="mermaid m-0"
        data-mermaid-status={status}
      >
        {code}
      </pre>
    </div>
  );
}

/**
 * Renders parsed frontmatter as a compact two-column table. We use the same
 * table class names as the global markdown table styles (`.markdown-output
 * table` / `.prose table`) so the row/column visuals stay consistent with
 * tables that the user writes inside the document body.
 */
function FrontmatterTable({
  raw,
  format,
}: {
  raw: string;
  format: 'yaml' | 'toml';
}) {
  const { t } = useTranslation('chat-parts');
  const rows =
    format === 'toml' ? parseTomlFrontmatter(raw) : parseYamlFrontmatter(raw);
  if (rows.length === 0) return null;
  return (
    <div className="table-wrapper frontmatter-table">
      <table>
        <thead>
          <tr>
            <th style={{ width: '30%' }}>{t('markdown.frontmatter.key')}</th>
            <th>{t('markdown.frontmatter.value')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="font-mono text-[12px]">{r.key}</td>
              <td className="font-mono text-[12px] whitespace-pre-wrap break-words">
                {r.value}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
/** react-markdown drops `data:` URLs; allow inline raster images, never links. */
const inlineImageDataUrl =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i;

/**
 * Agents write `file:///<path>` links to sandbox files. The empty-host form
 * (`file://` followed by a single slash) is rewritten to the plain path, so
 * `projectFileFromHref` resolves it with its usual rules; a `?`/`#` suffix is
 * part of the path and stays. A host (`file://host/x`) is not rewritten and
 * keeps the default handling.
 */
function fileUrlToPath(url: string): string | null {
  const rest = /^file:\/\/(.*)$/i.exec(url)?.[1];
  if (rest === undefined || !rest.startsWith('/') || rest.startsWith('//'))
    return null;
  return rest;
}

const markdownUrlTransform: NonNullable<Options['urlTransform']> = (
  url,
  key,
  node,
) => {
  if (key === 'href') {
    const path = fileUrlToPath(url);
    if (path !== null) {
      // Remember the node so MarkdownAnchor can tell a rewritten `file://`
      // link apart from a plain path link.
      fileUrlAnchorNodes.add(node);
      url = path;
    }
  }
  return key === 'src' && node.tagName === 'img' && inlineImageDataUrl.test(url)
    ? url
    : // `README.md:10` reads as a URL scheme and would be emptied.
      isBareFileLineReference(url)
      ? url
      : defaultUrlTransform(url);
};

const markdownComponents = {
  a: MarkdownAnchor,
  img: MarkdownImage,
  pre: CopyableCodeBlock,
  blockquote: StyledBlockquote,
  table: TableWrapper,
  th: tableCell('th'),
  td: tableCell('td'),
  'tool-activity-group': ToolActivityGroup,
  'tool-call': ToolCall,
  'mcp-app-blocks': McpAppBlocks,
};

// A question's text is untrusted prose: its fences stay plain code and it has
// no tool-activity grouping, so a nested ```askuserquestion cannot spawn a card.
const questionMarkdownComponents = {
  ...markdownComponents,
  pre: (props: React.HTMLAttributes<HTMLPreElement>) => (
    <CopyableCodeBlock {...props} interactive={false} />
  ),
  // No wrapper element: the blocks are direct children of the question card.
  p: ({
    node: _node,
    className,
    ...props
  }: React.HTMLAttributes<HTMLParagraphElement> & { node?: unknown }) => (
    <p
      {...props}
      className={cn(
        'text-sm text-black/90 mb-2.5 whitespace-pre-line dark:text-white/90',
        className,
      )}
    />
  ),
};

function QuestionMarkdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      components={questionMarkdownComponents}
      urlTransform={markdownUrlTransform}
    >
      {children}
    </ReactMarkdown>
  );
}

function createLiveRevealPlugin(progress: number, preserveLayout = false) {
  return () => (tree: any) => {
    let totalWords = 0;
    const count = (node: any) => {
      if (node?.type === 'text' && typeof node.value === 'string') {
        totalWords += node.value.match(/\S+/g)?.length ?? 0;
      }
      for (const child of node?.children ?? []) count(child);
    };
    count(tree);
    const visibleWords = Math.floor(
      totalWords * Math.max(0, Math.min(1, progress)),
    );
    let wordIndex = 0;
    const wrap = (node: any) => {
      if (!Array.isArray(node?.children)) return;
      node.children = node.children.flatMap((child: any) => {
        if (child?.type !== 'text' || typeof child.value !== 'string') {
          if (
            child?.type === 'element' &&
            child.tagName === 'br' &&
            wordIndex >= visibleWords
          ) {
            child.properties = {
              ...child.properties,
              ...(preserveLayout
                ? { style: 'visibility: hidden' }
                : { hidden: true }),
            };
          }
          wrap(child);
          return [child];
        }
        return child.value
          .split(/(\s+)/)
          .filter(Boolean)
          .map((part: string) => {
            if (/^\s+$/.test(part)) return { type: 'text', value: part };
            const hidden = wordIndex++ >= visibleWords;
            return {
              type: 'element',
              tagName: 'span',
              properties: {
                dataUi: 'live-voice-reveal-word',
                ...(hidden
                  ? preserveLayout
                    ? { style: 'visibility: hidden' }
                    : { hidden: true }
                  : {}),
              },
              children: [{ type: 'text', value: part }],
            };
          });
      });
    };
    wrap(tree);
  };
}

export function MarkdownContent({
  children,
  onSendMessage,
  onImplementPlan,
  onSendPlanToKanban,
  onOpenArtifact,
  projectFolder,
  questionAnswer,
  liveRevealProgress,
  liveRevealPreserveLayout,
  toolCallDisplay = 'expanded',
  toolActivityRunning = false,
  onToolDisclosureChange,
}: {
  children: string;
  onSendMessage?: QuestionSendHandler;
  onImplementPlan?: (artifactPath: string) => void;
  onSendPlanToKanban?: (plan: PlanKanbanAction) => Promise<void>;
  onOpenArtifact?: MarkdownFileOpenHandler;
  projectFolder?: string;
  questionAnswer?: string | QuestionAnswerValue;
  liveRevealProgress?: number;
  liveRevealPreserveLayout?: boolean;
  toolCallDisplay?: ToolCallDisplay;
  toolActivityRunning?: boolean;
  onToolDisclosureChange?: () => void;
}) {
  // Use prop if provided, otherwise inherit from outer context
  const outerSend = useContext(MarkdownSendContext);
  const sendFn = onSendMessage ?? outerSend;
  const toolActivityContext = useMemo(
    () => ({
      display: toolCallDisplay,
      running: toolActivityRunning,
      onDisclosureChange: onToolDisclosureChange,
    }),
    [onToolDisclosureChange, toolActivityRunning, toolCallDisplay],
  );
  const questionAnswerValue = useMemo<QuestionAnswerValue | null>(
    () =>
      typeof questionAnswer === 'string'
        ? { text: questionAnswer }
        : (questionAnswer ?? null),
    [questionAnswer],
  );
  const toolActivityPlugin = useMemo(
    () => createRemarkToolActivity(toolCallDisplay === 'compact'),
    [toolCallDisplay],
  );

  // Pull any leading frontmatter block out of the source. We render the
  // metadata ourselves (as a small key/value table) so it doesn't get
  // mangled by GFM's `---` rule into a stray `<hr>` + paragraph soup.
  const {
    frontmatter,
    format,
    body: rawBody,
  } = useMemo(
    () =>
      extractFrontmatter(
        // Older stored tool results may contain terminal carriage returns.
        // Keep their continuation lines inside the quoted tool result.
        (children ?? '').replace(/^>[^\n]*$/gm, (line) =>
          line.replace(/\r(?!$)/g, '\n> '),
        ),
      ),
    [children],
  );

  const rehypePlugins = useMemo(
    () =>
      liveRevealProgress == null
        ? [rehypeHighlight]
        : [
            rehypeHighlight,
            createLiveRevealPlugin(
              liveRevealProgress,
              liveRevealPreserveLayout,
            ),
          ],
    [liveRevealPreserveLayout, liveRevealProgress],
  );

  const liveSegments = useMemo(() => {
    const segments: Array<{ kind: 'markdown' | 'live'; value: string }> = [];
    // Marker syntax shown as inline Markdown code is explanatory prose, not a
    // control marker, and must remain intact for ReactMarkdown to render.
    const marker = /\[\[live:\s*([^\]\r\n]+)\]\]/gi;
    let cursor = 0;
    let match: RegExpExecArray | null;
    // Markers inside quoted lines (thinking, tool output) are not narration;
    // splitting there breaks the blockquote, so drop them from the quote.
    const body = rawBody.replace(/^>[^\n]*$/gm, (line) =>
      line.replace(/\[\[live:[^\]\r\n]*\]\]/gi, ' '),
    );
    while ((match = marker.exec(body)) !== null) {
      const codeExample =
        body.slice(0, match.index).trimEnd().endsWith('`') &&
        body
          .slice(match.index + match[0].length)
          .trimStart()
          .startsWith('`');
      if (codeExample) continue;
      if (match.index > cursor)
        segments.push({
          kind: 'markdown',
          value: body.slice(cursor, match.index),
        });
      segments.push({
        kind: 'live',
        value: match[1].replace(/[\t ]+/g, ' ').trim(),
      });
      cursor = match.index + match[0].length;
    }
    if (cursor < body.length || segments.length === 0)
      segments.push({ kind: 'markdown', value: body.slice(cursor) });
    return segments;
  }, [rawBody]);

  const md = (
    <>
      {liveSegments.map((segment, index) =>
        segment.kind === 'live' ? (
          <span
            key={`live-${index}`}
            data-ui="chat-live-status"
            role="status"
            className="not-prose styled-bq bq-thinking block text-[0.8125rem] leading-[1.5]"
          >
            <span className="whitespace-pre-wrap break-words">
              {segment.value}
            </span>
          </span>
        ) : segment.value ? (
          <ReactMarkdown
            key={`markdown-${index}`}
            remarkPlugins={[remarkGfm, toolActivityPlugin]}
            rehypePlugins={rehypePlugins}
            components={markdownComponents}
            urlTransform={markdownUrlTransform}
          >
            {segment.value}
          </ReactMarkdown>
        ) : null,
      )}
    </>
  );

  const withFrontmatter =
    frontmatter && format ? (
      <>
        <FrontmatterTable raw={frontmatter} format={format} />
        {md}
      </>
    ) : (
      md
    );

  // Wrap in send context if we have a send function
  const withSend = sendFn ? (
    <MarkdownSendContext.Provider value={sendFn}>
      {withFrontmatter}
    </MarkdownSendContext.Provider>
  ) : (
    withFrontmatter
  );
  const withPlan = onImplementPlan ? (
    <MarkdownPlanContext.Provider value={onImplementPlan}>
      {withSend}
    </MarkdownPlanContext.Provider>
  ) : (
    withSend
  );
  const withPlanKanban = onSendPlanToKanban ? (
    <MarkdownPlanKanbanContext.Provider value={onSendPlanToKanban}>
      {withPlan}
    </MarkdownPlanKanbanContext.Provider>
  ) : (
    withPlan
  );
  const withArtifactOpen = onOpenArtifact ? (
    <MarkdownArtifactOpenContext.Provider value={onOpenArtifact}>
      {withPlanKanban}
    </MarkdownArtifactOpenContext.Provider>
  ) : (
    withPlanKanban
  );

  const withAnswer = questionAnswerValue ? (
    <MarkdownAnswerContext.Provider value={questionAnswerValue}>
      {withArtifactOpen}
    </MarkdownAnswerContext.Provider>
  ) : (
    withArtifactOpen
  );

  return (
    <ToolActivityDisplayContext.Provider value={toolActivityContext}>
      <MarkdownProjectFolderContext.Provider value={projectFolder}>
        {withAnswer}
      </MarkdownProjectFolderContext.Provider>
    </ToolActivityDisplayContext.Provider>
  );
}
