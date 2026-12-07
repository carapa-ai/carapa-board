import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from 'react';
import {
  useInfiniteQuery,
  useIsFetching,
  type UseInfiniteQueryResult,
  useQueryClient,
} from '@tanstack/react-query';
import {
  ChevronLeft,
  Check,
  ChevronRight,
  Folder,
  FolderOpen,
  Grid2X2,
  List,
  Loader2,
  RefreshCw,
  TreePine,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Select, SelectItem } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { FieldRow } from '@/components/ui/field-row';
import { WorkspaceToolbar, WorkspaceToolbarRow } from './workspace-toolbar';
import type { FileExplorerEntry } from '@/types';
import { fileIconFor, formatFileSize } from '@/lib/file-type';
import { SecureImage } from '@/components/secure-image';
import { SearchInput } from '@/components/ui/search-input';
import { ImageHoverPreview } from '@/components/image-hover-preview';
import {
  useFileEntryMenu,
  type BulkResult,
  type FileEntryActions,
} from './file-actions-menu';
import { uiLocale } from '@/lib/i18n';

export type FileExplorerMode = 'tree' | 'list' | 'grid';
const responsiveGridStyle: CSSProperties = {
  gridTemplateColumns: 'repeat(auto-fit, minmax(11rem, 1fr))',
};
interface FileExplorerSort {
  sort: 'name' | 'modified';
  order: 'asc' | 'desc';
}
const VIEW_MODES = [
  { mode: 'tree', labelKey: 'files.viewTree', Icon: TreePine },
  { mode: 'list', labelKey: 'files.viewList', Icon: List },
  { mode: 'grid', labelKey: 'files.viewGrid', Icon: Grid2X2 },
] as const;

const SORT_OPTIONS: {
  value: string;
  labelKey: string;
  sort: FileExplorerSort;
}[] = [
  {
    value: 'name-asc',
    labelKey: 'files.sortNameAsc',
    sort: { sort: 'name', order: 'asc' },
  },
  {
    value: 'name-desc',
    labelKey: 'files.sortNameDesc',
    sort: { sort: 'name', order: 'desc' },
  },
  {
    value: 'modified-desc',
    labelKey: 'files.sortNewest',
    sort: { sort: 'modified', order: 'desc' },
  },
  {
    value: 'modified-asc',
    labelKey: 'files.sortOldest',
    sort: { sort: 'modified', order: 'asc' },
  },
];
const DEFAULT_SORT_VALUE = 'name-asc';
const SortContext = createContext<FileExplorerSort | undefined>(undefined);
const sortKey = (sort?: FileExplorerSort) =>
  sort ? `${sort.sort}-${sort.order}` : DEFAULT_SORT_VALUE;
function formatModified(modifiedAt: string) {
  return new Date(modifiedAt).toLocaleString(uiLocale(), {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export interface FileExplorerSource {
  id: string;
  label: string;
  /** Lists honour the explorer's sort selection when true. */
  sortable?: boolean;
  list: (
    path: string,
    cursor?: string,
    sort?: FileExplorerSort,
  ) => Promise<{
    entries?: FileExplorerEntry[];
    nextCursor?: string;
    available?: boolean;
    reason?: string;
  }>;
  search?: (
    query: string,
    cursor?: string,
  ) => Promise<{ entries?: FileExplorerEntry[]; nextCursor?: string }>;
  thumbnailUrl?: (entry: FileExplorerEntry) => string | undefined;
  imagePreviewUrl?: (entry: FileExplorerEntry) => string | undefined;
  dragReference?: (
    entry: FileExplorerEntry,
  ) => { payloads: Record<string, string> } | undefined;
  open: (entry: FileExplorerEntry) => void;
  /**
   * Marks caches the source's `list`/`search` read through (beyond the
   * explorer's own queries) as stale, so a manual refresh reaches the server.
   */
  refresh?: () => Promise<void> | void;
  renderDetails?: (
    entry: FileExplorerEntry,
    mode: FileExplorerMode,
  ) => ReactNode;
  renderActions?: (
    entry: FileExplorerEntry,
    mode: FileExplorerMode,
  ) => ReactNode;
  /** Row context menu (Open, Download, Copy path and, when allowed, edits). */
  actions?: FileEntryActions;
}

const rowSelector = (sourceId: string, path?: string) =>
  `[data-source-id="${CSS.escape(sourceId)}"]${
    path === undefined ? '[data-path]' : `[data-path="${CSS.escape(path)}"]`
  }`;

/** A row, by source id and source-relative path. */
export interface ExplorerRowTarget {
  sourceId: string;
  path: string;
}

/**
 * For a row about to disappear or change path (delete, rename, move): remembers
 * the rows around it and returns a function that, once the list has
 * re-rendered, focuses the row at its new place if it is visible (`renamedTo`
 * in the same source, or any of `elsewhere`, e.g. the destination in another
 * section), else a surviving sibling (next, then previous), its parent folder
 * row, or the nearest other row. When none is left (the listing or the search
 * results became empty, or a search no longer matches the renamed file) it
 * falls back to the visible source-root row, the source's refresh button, and
 * finally the search box.
 */
export function focusAfterChange(sourceId: string, path: string) {
  const rows = [
    ...document.querySelectorAll<HTMLElement>(rowSelector(sourceId)),
  ].map((row) => row.dataset.path!);
  const at = rows.indexOf(path);
  const folderOf = (row: string) =>
    row.slice(0, Math.max(row.lastIndexOf('/'), 0));
  const gone = (other: string) =>
    other === path || other.startsWith(`${path}/`);
  const after = rows.slice(at + 1).filter((other) => !gone(other));
  const before = rows
    .slice(0, at)
    .reverse()
    .filter((other) => !gone(other));
  // Same folder first (next, then previous), then its folder row, then any row.
  const siblings = [...after, ...before].filter(
    (other) => folderOf(other) === folderOf(path),
  );
  const survivors = [
    ...siblings,
    ...(folderOf(path) ? [folderOf(path)] : []),
    ...after,
    ...before,
  ];
  const id = CSS.escape(sourceId);
  return (renamedTo?: string, elsewhere: readonly ExplorerRowTarget[] = []) =>
    requestAnimationFrame(() => {
      const selectors = [
        ...(renamedTo === undefined ? [] : [rowSelector(sourceId, renamedTo)]),
        ...elsewhere.map((target) => rowSelector(target.sourceId, target.path)),
        ...survivors.map((other) => rowSelector(sourceId, other)),
        `[data-ui="file-explorer-source-root"][data-source-id="${id}"]`,
        `[data-ui="file-explorer-refresh"][data-source-id="${id}"]`,
        '[data-ui="file-explorer-search"]',
      ];
      for (const selector of selectors)
        for (const el of document.querySelectorAll<HTMLElement>(selector))
          if (el.offsetParent && !(el as HTMLButtonElement).disabled)
            return el.focus();
    });
}

function scrollParent(node: HTMLElement | null): HTMLElement | null {
  for (let el = node?.parentElement; el; el = el.parentElement) {
    if (/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY)) return el;
  }
  return null;
}

/**
 * Sentinel at the end of a paged listing: loads the next page once it comes
 * within 200px of the nearest scrolling ancestor. The observer is recreated
 * after every fetch, so a sentinel that stays in view keeps loading pages.
 */
function AutoLoadMore({
  query,
}: {
  query: Pick<
    UseInfiniteQueryResult,
    | 'hasNextPage'
    | 'isFetchingNextPage'
    | 'isFetchNextPageError'
    | 'fetchNextPage'
  >;
}) {
  const { t } = useTranslation('workspace');
  const ref = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError } = query;
  const fetchNextPage = query.fetchNextPage;
  const idle = hasNextPage && !isFetchingNextPage && !isFetchNextPageError;
  useEffect(() => {
    const node = ref.current;
    if (!idle || !node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (hits) => {
        if (!hits.some((hit) => hit.isIntersecting)) return;
        observer.disconnect();
        void fetchNextPage();
      },
      { root: scrollParent(node), rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [idle, fetchNextPage]);
  if (!hasNextPage) return null;
  return (
    <div
      ref={ref}
      data-ui="file-explorer-auto-load"
      aria-live="polite"
      className="flex min-h-9 items-center px-2 text-xs text-muted-foreground"
    >
      {isFetchingNextPage ? (
        t('common:loading')
      ) : isFetchNextPageError ? (
        <>
          {t('files.loadMoreFailed')}{' '}
          <button
            type="button"
            className="ml-1 underline"
            onClick={() => void fetchNextPage()}
          >
            {t('common:retry')}
          </button>
        </>
      ) : null}
    </div>
  );
}

function EntryRow({
  source,
  entry,
  mode,
  depth = 0,
  onNavigate,
  selection,
}: {
  source: FileExplorerSource;
  entry: FileExplorerEntry;
  mode: FileExplorerMode;
  depth?: number;
  /** Folder click handler for drill-down lists; folders expand in place without it. */
  onNavigate?: () => void;
  /**
   * Selection mode: a click toggles the row instead of opening it and the
   * row menu and its shortcuts are off.
   */
  selection?: { selected: boolean; disabled: boolean; toggle: () => void };
}) {
  const { t } = useTranslation('workspace');
  const [open, setOpen] = useState(false);
  const entryMenu = useFileEntryMenu(source.actions, entry, () =>
    source.open(entry),
  );
  const sort = useContext(SortContext);
  const children = useInfiniteQuery({
    queryKey: ['fileExplorer', source.id, entry.path, sortKey(sort)],
    queryFn: ({ pageParam }) => source.list(entry.path, pageParam, sort),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
    enabled: open && entry.kind === 'directory',
  });
  const marker =
    entry.kind === 'directory' ? 'file-explorer-folder' : 'file-explorer-file';
  // Files and folders share one drag contract: the source decides the payloads
  // (or returns undefined to opt an entry out of dragging).
  const dragProps = {
    draggable: !!source.dragReference?.(entry),
    onDragStart: (event: DragEvent<HTMLButtonElement>) => {
      const reference = source.dragReference?.(entry);
      if (!reference) return;
      for (const [type, value] of Object.entries(reference.payloads)) {
        event.dataTransfer.setData(type, value);
      }
      event.dataTransfer.effectAllowed = 'copy';
    },
  };
  const grid = mode === 'grid';
  const list = mode === 'list';
  const thumbnailUrl = grid ? source.thumbnailUrl?.(entry) : undefined;
  const imagePreviewUrl = source.imagePreviewUrl?.(entry);
  // Tree view keeps dates to file rows under a modified-date sort; list and
  // grid view show every row's date whatever the sort.
  const showModified =
    !!entry.modifiedAt &&
    (mode !== 'tree' || (entry.kind === 'file' && sort?.sort === 'modified'));
  const FileIcon = fileIconFor(entry.name);
  const selectedState = selection?.selected ? 'true' : 'false';
  // Spread instead of the row menu's props; the click handler differs per row kind.
  const selectProps = selection && {
    'aria-pressed': selection.selected,
    'data-selected': selectedState,
    disabled: selection.disabled,
  };
  const selectClass = selection
    ? `max-md:min-h-11 ${selection.selected ? 'bg-primary/10 ring-1 ring-primary/60' : ''}`
    : '';
  // Sits where the row's "…" button is while selecting.
  const checkbox = selection ? (
    <span
      data-ui="file-explorer-select-checkbox"
      data-selected={selectedState}
      aria-hidden
      className="pointer-events-none absolute right-1 top-0.5 flex size-8 items-center justify-center max-md:right-0 max-md:top-0 max-md:size-11"
    >
      <span
        className={`flex size-5 items-center justify-center rounded border ${selection.selected ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/60 bg-background'}`}
      >
        {selection.selected && <Check className="size-3.5" />}
      </span>
    </span>
  ) : (
    entryMenu.menu
  );
  const subtitle =
    entry.origin ?? (entry.path !== entry.name ? entry.path : undefined);
  const size =
    entry.sizeBytes !== undefined ? (
      <span
        data-ui="file-explorer-size"
        className={`shrink-0 whitespace-nowrap text-[10px] tabular-nums text-muted-foreground ${grid ? '' : `text-right ${list ? 'w-14' : 'w-16'}`}`}
      >
        {formatFileSize(entry.sizeBytes)}
      </span>
    ) : null;
  const modified = showModified && (
    <time
      data-ui="file-explorer-modified"
      dateTime={entry.modifiedAt}
      className={`text-[10px] text-muted-foreground ${list || entry.kind === 'directory' ? 'min-w-0 truncate' : 'shrink-0'}`}
    >
      {formatModified(entry.modifiedAt!)}
    </time>
  );
  const details = (
    <>
      {source.renderDetails?.(entry, mode)}
      {!list && modified}
      {entry.ignored && (
        <span className="shrink-0 rounded bg-muted px-1 text-[9px]">
          {t('files.ignored')}
        </span>
      )}
    </>
  );
  if (entry.kind === 'directory') {
    const folderIcon = open ? (
      <FolderOpen className="size-5 shrink-0 text-primary/80" />
    ) : (
      <Folder className="size-5 shrink-0 text-primary/80" />
    );
    const folderClass = grid
      ? 'flex min-h-24 w-full min-w-0 flex-col items-start gap-2 overflow-hidden rounded-lg border border-border/60 bg-muted/20 p-3 text-left transition-colors hover:border-border hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      : 'flex min-h-10 w-full min-w-0 items-center gap-2 overflow-hidden rounded-md px-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
    return (
      <div className="min-w-0">
        <div className="relative min-w-0">
          {entryMenu.renaming ? (
            entryMenu.renameField(folderIcon, folderClass)
          ) : (
            <button
              ref={entryMenu.rowRef}
              data-ui={marker}
              data-source-id={source.id}
              data-path={entry.path}
              {...dragProps}
              {...(selectProps ?? entryMenu.rowProps)}
              onClick={
                selection
                  ? selection.toggle
                  : entryMenu.guard(() =>
                      onNavigate ? onNavigate() : setOpen(!open),
                    )
              }
              className={`${folderClass} ${source.actions ? 'pr-12' : ''} ${selectClass}`}
            >
              {folderIcon}
              {modified ? (
                <span className="flex w-full min-w-0 flex-col">
                  <span className="truncate text-xs font-medium">
                    {entry.name}
                  </span>
                  {modified}
                </span>
              ) : (
                <span className="w-full min-w-0 truncate text-xs font-medium">
                  {entry.name}
                </span>
              )}
            </button>
          )}
          {checkbox}
        </div>
        {open && (
          <div className="ml-3 border-l border-border/50 pl-1">
            {children.isLoading ? (
              <Loader2 className="m-2 size-4 animate-spin" />
            ) : children.isError && !children.isFetchNextPageError ? (
              <p className="p-2 text-xs text-destructive">
                {t('files.folderLoadFailed')}
              </p>
            ) : (
              <>
                <Entries
                  source={source}
                  entries={
                    children.data?.pages.flatMap(
                      (page) => page.entries ?? [],
                    ) ?? []
                  }
                  mode="tree"
                  depth={depth + 1}
                />
                {!children.data?.pages.flatMap((page) => page.entries ?? [])
                  .length && (
                  <p className="p-2 text-xs text-muted-foreground">
                    {t('files.emptyFolder')}
                  </p>
                )}
                <AutoLoadMore query={children} />
              </>
            )}
          </div>
        )}
      </div>
    );
  }
  const fileClass = grid
    ? `flex min-h-32 w-full min-w-0 flex-col items-start gap-2 overflow-hidden rounded-lg border border-border/60 bg-muted/20 p-3 pr-12 text-left transition-colors hover:border-border hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${entry.ignored ? 'text-muted-foreground opacity-70' : ''}`
    : `@container flex min-h-10 w-full min-w-0 items-center gap-2 overflow-hidden rounded-md px-2 pr-12 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${entry.ignored ? 'text-muted-foreground' : ''}`;
  return (
    <div
      className="relative min-w-0"
      data-ui="file-explorer-entry"
      data-layout={mode}
    >
      {entryMenu.renaming ? (
        entryMenu.renameField(
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <FileIcon className="size-4" />
          </span>,
          fileClass,
        )
      ) : (
        <button
          ref={entryMenu.rowRef}
          data-ui={marker}
          data-source-id={source.id}
          data-path={entry.path}
          {...dragProps}
          {...(selectProps ?? entryMenu.rowProps)}
          onClick={
            selection
              ? selection.toggle
              : entryMenu.guard(() => source.open(entry))
          }
          className={`${fileClass} ${selectClass}`}
        >
          {imagePreviewUrl ? (
            <ImageHoverPreview
              src={imagePreviewUrl}
              alt={entry.name}
              side="left"
            >
              <span className="inline-flex shrink-0">
                {thumbnailUrl ? (
                  <SecureImage
                    src={thumbnailUrl}
                    alt=""
                    loading="lazy"
                    className="size-11 shrink-0 rounded-md border border-border/50 bg-muted object-cover"
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                    <FileIcon className="size-4" />
                  </span>
                )}
              </span>
            </ImageHoverPreview>
          ) : thumbnailUrl ? (
            <SecureImage
              src={thumbnailUrl}
              alt=""
              loading="lazy"
              className="size-11 shrink-0 rounded-md border border-border/50 bg-muted object-cover"
            />
          ) : (
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <FileIcon className="size-4" />
            </span>
          )}
          <span className="min-w-0 max-w-full flex-1 overflow-hidden">
            <span
              className={`block text-xs font-medium ${grid ? 'line-clamp-2 max-h-8 overflow-hidden break-words' : 'truncate'}`}
              title={entry.name}
            >
              {entry.name}
            </span>
            {list && modified ? (
              <span className="flex min-w-0 items-center gap-2 text-[10px] text-muted-foreground">
                {subtitle && (
                  <span className="min-w-0 truncate">{subtitle}</span>
                )}
                {modified}
              </span>
            ) : (
              subtitle && (
                <span className="block truncate text-[10px] text-muted-foreground">
                  {subtitle}
                </span>
              )
            )}
          </span>
          {grid ? (
            <span className="mt-auto flex w-full min-w-0 items-end justify-between gap-2">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                {details}
              </span>
              {size}
            </span>
          ) : (
            <span className="flex min-w-0 shrink items-center justify-end gap-2">
              {details}
              {size}
            </span>
          )}
        </button>
      )}
      {checkbox}
      {source.renderActions?.(entry, mode)}
    </div>
  );
}

function SourceRefreshButton({
  source,
  className = '',
}: {
  source: FileExplorerSource;
  className?: string;
}) {
  const { t } = useTranslation('workspace');
  const queryClient = useQueryClient();
  const fetching =
    useIsFetching({ queryKey: ['fileExplorer', source.id] }) +
      useIsFetching({ queryKey: ['fileExplorerSearch', source.id] }) >
    0;
  return (
    <button
      type="button"
      data-ui="file-explorer-refresh"
      data-source-id={source.id}
      aria-label={t('files.refresh', { label: source.label })}
      title={t('files.refresh', { label: source.label })}
      disabled={fetching}
      onClick={async (event) => {
        event.stopPropagation();
        await source.refresh?.();
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ['fileExplorer', source.id],
          }),
          queryClient.invalidateQueries({
            queryKey: ['fileExplorerSearch', source.id],
          }),
        ]);
      }}
      className={`flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 ${className}`}
    >
      <RefreshCw className={`size-3.5 ${fetching ? 'animate-spin' : ''}`} />
    </button>
  );
}

function SearchResults({
  source,
  query,
  mode,
}: {
  source: FileExplorerSource;
  query: string;
  mode: FileExplorerMode;
}) {
  const { t } = useTranslation('workspace');
  const result = useInfiniteQuery({
    queryKey: ['fileExplorerSearch', source.id, query],
    queryFn: ({ pageParam }) => source.search!(query, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
    enabled: !!source.search,
  });
  const entries =
    result.data?.pages.flatMap((page) => page.entries ?? []) ?? [];
  return (
    <section className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          {source.label}
        </h3>
        <SourceRefreshButton source={source} />
      </div>
      {result.isLoading ? (
        <Loader2 className="m-2 size-4 animate-spin" />
      ) : result.isError && !result.isFetchNextPageError ? (
        <p className="py-2 text-xs text-destructive">
          {t('files.searchFailed')}
        </p>
      ) : entries.length ? (
        <>
          <Entries source={source} entries={entries} mode={mode} />
          <AutoLoadMore query={result} />
        </>
      ) : (
        <p className="py-2 text-xs text-muted-foreground">
          {t('files.noMatches')}
        </p>
      )}
    </section>
  );
}

function Entries({
  source,
  entries,
  mode,
  depth = 0,
}: {
  source: FileExplorerSource;
  entries: FileExplorerEntry[];
  mode: FileExplorerMode;
  depth?: number;
}) {
  const grid = mode === 'grid';
  return (
    <div
      data-ui="file-explorer-entries"
      data-layout={mode}
      style={grid ? responsiveGridStyle : undefined}
      className={grid ? 'grid min-w-0 gap-2' : 'min-w-0 space-y-0.5'}
    >
      {entries.map((entry) => (
        <EntryRow
          key={`${entry.kind}:${entry.path}`}
          source={source}
          entry={entry}
          mode={mode}
          depth={depth}
        />
      ))}
    </div>
  );
}

function SourceRoot({
  source,
  mode,
  visible,
  onExitSource,
  resetKey,
}: {
  source: FileExplorerSource;
  mode: FileExplorerMode;
  visible: boolean;
  onExitSource?: () => void;
  /** Ends selection mode whenever it changes (a submitted search). */
  resetKey: number;
}) {
  const { t } = useTranslation('workspace');
  const [treePath] = useState('');
  const [path, setFolder] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // Bumped whenever the selection is dropped, so a batch that finishes later
  // does not touch a newer selection.
  const epoch = useRef(0);
  const focusAfter = useRef(false);
  const section = useRef<HTMLElement>(null);
  const endSelection = (restoreFocus = false) => {
    epoch.current += 1;
    focusAfter.current = restoreFocus;
    setSelecting(false);
    setSelected((current) => (current.size ? new Set() : current));
  };
  const setPath = (next: string) => {
    endSelection();
    setFolder(next);
  };
  useEffect(() => {
    endSelection();
  }, [mode, resetKey]);
  const activePath = mode === 'tree' ? treePath : path;
  const sort = useContext(SortContext);
  const page = useInfiniteQuery({
    queryKey: ['fileExplorer', source.id, mode, activePath, sortKey(sort)],
    queryFn: ({ pageParam }) => source.list(activePath, pageParam, sort),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (result) => result.nextCursor,
    enabled: visible && (mode === 'tree' ? expanded : true),
  });
  const entries =
    page.data?.pages.flatMap((result) => result.entries ?? []) ?? [];
  const edit = source.actions?.edit;
  const manageable = edit
    ? entries.filter((entry) => edit.canManage(entry))
    : [];
  const selectionOn = mode !== 'tree' && selecting && manageable.length > 0;
  const chosen = manageable.filter((entry) => selected.has(entry.path));
  // The current listing, for a batch that finishes after later refreshes.
  const listed = useRef(new Set<string>());
  listed.current = new Set(manageable.map((entry) => entry.path));
  // A selected path that left the listing drops out of the selection itself,
  // so it neither counts nor comes back selected if it reappears.
  useEffect(() => {
    if (!page.data) return;
    setSelected((current) => {
      const kept = [...current].filter((entry) => listed.current.has(entry));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [page.data]);
  const toggleEntry = (entryPath: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(entryPath)) next.add(entryPath);
      return next;
    });
  const runBulk = (kind: 'moveMany' | 'removeMany') => {
    if (!edit || busy || !chosen.length) return;
    const runEpoch = epoch.current;
    const finish = (result?: BulkResult) => {
      setBusy(false);
      if (runEpoch !== epoch.current) return;
      const done = new Set(result?.done);
      const remaining = new Set(
        [...selected].filter(
          (entry) => !done.has(entry) && listed.current.has(entry),
        ),
      );
      // Declined, skipped and failed items stay selected, in selection mode.
      if (!remaining.size) endSelection(true);
      else {
        focusAfter.current = true;
        setSelected(remaining);
      }
    };
    void edit[kind](chosen, (batch) => {
      setBusy(true);
      void batch.then(finish, () => finish());
    });
  };
  // After a batch or Cancel the focused control is gone: land inside the
  // explorer (a frame later, once a closing dialog has released focus).
  useEffect(() => {
    if (!focusAfter.current) return;
    focusAfter.current = false;
    const frame = requestAnimationFrame(() => {
      const root = section.current;
      const target =
        root?.querySelector<HTMLElement>('[data-selected="true"]') ??
        root?.querySelector<HTMLElement>(
          '[data-ui="file-explorer-select-toggle"], [data-ui="file-explorer-source-root"]',
        );
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  });
  const backLabel = path
    ? t('files.backIn', { label: source.label })
    : t('files.backToSources');
  if (mode === 'tree')
    return (
      <section
        className="overflow-hidden rounded-lg border border-border/60 bg-muted/10"
        hidden={!visible}
      >
        <div className="flex min-w-0 items-center pr-1">
          <button
            data-ui="file-explorer-folder"
            data-source-id={source.id}
            data-path=""
            aria-expanded={expanded}
            className="flex min-h-10 min-w-0 flex-1 items-center gap-2 px-3 text-left text-xs font-medium transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronRight
              className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
            <span className="truncate">{source.label}</span>
          </button>
          <SourceRefreshButton source={source} />
        </div>
        {expanded && (
          <>
            {page.isLoading ? (
              <Loader2 className="m-3 size-4 animate-spin" />
            ) : (page.isError && !page.isFetchNextPageError) ||
              page.data?.pages[0]?.available === false ? (
              <p className="p-3 text-xs text-muted-foreground">
                {page.data?.pages[0]?.reason === 'no-repo'
                  ? t('files.noRepo')
                  : page.data?.pages[0]?.reason === 'sandbox-stale'
                    ? t('files.sandboxStale')
                    : t('files.loadFailed')}
              </p>
            ) : (
              <div className="p-1">
                <Entries source={source} entries={entries} mode="tree" />
                {!entries.length && (
                  <p className="p-2 text-xs text-muted-foreground">
                    {t('files.emptyFolder')}
                  </p>
                )}
                <AutoLoadMore query={page} />
              </div>
            )}
          </>
        )}
      </section>
    );
  return (
    <section ref={section} className="min-w-0 space-y-2" hidden={!visible}>
      <div className="flex min-w-0 items-center gap-1 rounded-md bg-muted/30 p-1 text-xs">
        <button
          data-ui="file-explorer-contextual-back"
          data-action={path ? 'parent-folder' : 'source-chooser'}
          data-state={path ? 'nested' : 'source-root'}
          aria-label={backLabel}
          title={backLabel}
          disabled={!path && !onExitSource}
          className="flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          onClick={() => {
            if (path) setPath(path.split('/').slice(0, -1).join('/'));
            else {
              endSelection();
              onExitSource?.();
            }
          }}
        >
          <ChevronLeft className="size-4" />
        </button>
        <button
          type="button"
          data-ui="file-explorer-source-root"
          data-source-id={source.id}
          onClick={() => setPath('')}
        >
          <strong>{source.label}</strong>
        </button>
        <nav
          aria-label={t('files.breadcrumbs', { label: source.label })}
          className="flex min-w-0 flex-1 items-center gap-1 truncate"
        >
          {path
            .split('/')
            .filter(Boolean)
            .map((segment, index, parts) => {
              const crumbPath = parts.slice(0, index + 1).join('/');
              return (
                <span
                  key={crumbPath}
                  className="flex min-w-0 items-center gap-1"
                >
                  <span>/</span>
                  <button
                    type="button"
                    className="truncate text-muted-foreground hover:text-foreground"
                    onClick={() => setPath(crumbPath)}
                  >
                    {segment}
                  </button>
                </span>
              );
            })}
        </nav>
        {manageable.length > 0 && (
          <button
            type="button"
            data-ui="file-explorer-select-toggle"
            aria-pressed={selectionOn}
            className="shrink-0 rounded px-2 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground max-md:min-h-11"
            onClick={() => (selectionOn ? endSelection() : setSelecting(true))}
          >
            {t('files.select')}
          </button>
        )}
        <SourceRefreshButton source={source} />
      </div>
      {selectionOn && (
        <div
          role="toolbar"
          aria-label={t('files.selectionActions')}
          data-ui="file-explorer-selection-bar"
          aria-busy={busy}
          className="flex min-w-0 flex-wrap items-center gap-1 rounded-md bg-muted/30 p-1 text-xs"
        >
          <span
            data-ui="file-explorer-selection-count"
            aria-live="polite"
            className="mr-auto px-1 font-medium"
          >
            {t('files.selectedCount', { count: chosen.length })}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-ui="file-explorer-select-all"
            className="max-md:min-h-11"
            disabled={busy}
            onClick={() =>
              setSelected(new Set(manageable.map((entry) => entry.path)))
            }
          >
            {t('files.selectAll')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-ui="file-explorer-bulk-move"
            className="max-md:min-h-11"
            disabled={busy || !chosen.length}
            onClick={() => runBulk('moveMany')}
          >
            {t('files.move')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            data-ui="file-explorer-bulk-delete"
            className="max-md:min-h-11"
            disabled={busy || !chosen.length}
            onClick={() => runBulk('removeMany')}
          >
            {t('common:delete')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-ui="file-explorer-select-cancel"
            className="max-md:min-h-11"
            onClick={() => endSelection(true)}
          >
            {t('common:cancel')}
          </Button>
        </div>
      )}
      {page.isLoading ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (page.isError && !page.isFetchNextPageError) ||
        page.data?.pages[0]?.available === false ? (
        <p className="text-xs text-destructive">
          {page.data?.pages[0]?.reason === 'sandbox-stale'
            ? t('files.sandboxStale')
            : t('files.loadFailed')}
        </p>
      ) : (
        <div
          data-ui="file-explorer-entries"
          data-layout={mode}
          style={mode === 'grid' ? responsiveGridStyle : undefined}
          className={
            mode === 'grid' ? 'grid min-w-0 gap-2' : 'min-w-0 space-y-0.5'
          }
        >
          {entries.map((entry) => (
            <EntryRow
              key={`${entry.kind}:${entry.path}`}
              source={source}
              entry={entry}
              mode={mode}
              onNavigate={
                entry.kind === 'directory'
                  ? () => setPath(entry.path)
                  : undefined
              }
              selection={
                selectionOn && edit?.canManage(entry)
                  ? {
                      selected: selected.has(entry.path),
                      disabled: busy,
                      toggle: () => toggleEntry(entry.path),
                    }
                  : undefined
              }
            />
          ))}
          {!entries.length && (
            <p className="p-2 text-xs text-muted-foreground">
              {t('files.emptyFolder')}
            </p>
          )}
          <AutoLoadMore query={page} />
        </div>
      )}
    </section>
  );
}

export function FileExplorer({
  sources,
  storageKey,
  active = true,
  defaultMode = 'tree',
  searchPlaceholder,
}: {
  sources: FileExplorerSource[];
  storageKey: string;
  active?: boolean;
  defaultMode?: FileExplorerMode;
  searchPlaceholder?: string;
}) {
  const { t } = useTranslation('workspace');
  const searchLabel = searchPlaceholder ?? t('files.searchPlaceholder');
  const [mode, setMode] = useState<FileExplorerMode>(
    () => (localStorage.getItem(storageKey) as FileExplorerMode) || defaultMode,
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(() =>
    sources.length === 1 ? sources[0]!.id : null,
  );
  const selectedSource =
    sources.find((source) => source.id === selectedSourceId) ?? null;
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [searchSubmits, setSearchSubmits] = useState(0);
  const set = (next: FileExplorerMode) => {
    localStorage.setItem(storageKey, next);
    setMode(next);
  };
  const sortStorageKey = `${storageKey}:sort`;
  const [sortValue, setSortValue] = useState(() => {
    const stored = localStorage.getItem(sortStorageKey);
    return SORT_OPTIONS.some((option) => option.value === stored)
      ? stored!
      : DEFAULT_SORT_VALUE;
  });
  const sortable = sources.some((source) => source.sortable);
  // The default order sends no sort params, matching the pre-sort requests.
  const sort =
    sortable && sortValue !== DEFAULT_SORT_VALUE
      ? SORT_OPTIONS.find((option) => option.value === sortValue)?.sort
      : undefined;
  return (
    <SortContext.Provider value={sort}>
      <div className="min-w-0" data-ui="file-explorer">
        <WorkspaceToolbar data-ui="file-explorer-toolbar">
          <WorkspaceToolbarRow>
            <div
              data-toolbar-group
              className="flex w-fit items-center gap-0.5 rounded-lg bg-muted/40 p-0.5"
              role="toolbar"
              aria-label={t('files.viewLabel')}
            >
              {VIEW_MODES.map(({ mode: viewMode, labelKey, Icon }) => (
                <button
                  key={viewMode}
                  data-ui={`file-explorer-view-${viewMode}`}
                  aria-label={t(labelKey)}
                  aria-pressed={mode === viewMode}
                  onClick={() => set(viewMode)}
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                >
                  <Icon className="size-4" />
                </button>
              ))}
            </div>
            {sortable && (
              <Select
                compact
                data-ui="file-explorer-sort"
                aria-label={t('files.sortLabel')}
                value={sortValue}
                onValueChange={(nextValue) => {
                  localStorage.setItem(sortStorageKey, nextValue);
                  setSortValue(nextValue);
                }}
              >
                {SORT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </SelectItem>
                ))}
              </Select>
            )}
          </WorkspaceToolbarRow>
          <FieldRow
            as="form"
            compact
            onSubmit={(event) => {
              event.preventDefault();
              setSearch(searchDraft.trim());
              setSearchSubmits((count) => count + 1);
            }}
          >
            <SearchInput
              compact
              data-ui="file-explorer-search"
              wrapperClassName="flex-1"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={searchLabel}
              aria-label={searchLabel}
            />
            <Button type="submit" size="sm">
              {t('files.search')}
            </Button>
            {search && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearch('');
                  setSearchDraft('');
                }}
              >
                {t('files.clearSearch')}
              </Button>
            )}
          </FieldRow>
        </WorkspaceToolbar>
        <div className="space-y-3 pt-2">
          {search ? (
            <div className="space-y-3">
              {sources
                .filter((source) => source.search)
                .map((source) => (
                  <SearchResults
                    key={source.id}
                    source={source}
                    query={search}
                    mode={mode}
                  />
                ))}
            </div>
          ) : (
            <>
              {mode !== 'tree' && !selectedSource ? (
                <div
                  style={mode === 'grid' ? responsiveGridStyle : undefined}
                  className={
                    mode === 'grid' ? 'grid min-w-0 gap-2' : 'space-y-1'
                  }
                >
                  {sources.map((source) => (
                    <button
                      key={source.id}
                      data-ui="file-explorer-folder"
                      data-source-id={source.id}
                      data-path=""
                      className="flex min-h-11 min-w-0 w-full items-center gap-2 overflow-hidden rounded-lg border border-border/60 bg-muted/20 px-3 text-left text-xs font-medium transition-colors hover:border-border hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setSelectedSourceId(source.id)}
                    >
                      <Folder className="size-5 shrink-0 text-primary/80" />
                      <span className="truncate">{source.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          )}
          <div hidden={Boolean(search)}>
            {sources.map((source) => (
              <SourceRoot
                key={source.id}
                source={source}
                mode={mode}
                resetKey={searchSubmits}
                onExitSource={
                  sources.length > 1
                    ? () => setSelectedSourceId(null)
                    : undefined
                }
                visible={
                  active &&
                  !search &&
                  (mode === 'tree' || source.id === selectedSourceId)
                }
              />
            ))}
          </div>
        </div>
      </div>
    </SortContext.Provider>
  );
}
