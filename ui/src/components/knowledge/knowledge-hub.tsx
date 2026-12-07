import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  SyntheticEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  useKnowledgeBases,
  useKnowledgeVectorStatus,
  useCreateKnowledgeBase,
  useUpdateKnowledgeBase,
  useDeleteKnowledgeBase,
  useIndexKnowledgeBase,
  useShareKnowledgeBase,
  useUnshareKnowledgeBase,
  useKnowledgeShares,
  useKnowledgeFiles,
} from '@/hooks/use-knowledge';
import { useProjects } from '@/hooks/use-projects';
import { Button } from '@/components/ui/button';
import { CardTitle, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SearchInput } from '@/components/ui/search-input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip } from '@/components/ui/tooltip';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { Badge } from '@/components/ui/badge';
import {
  Book,
  Plus,
  Trash2,
  RefreshCw,
  Loader2,
  Share2,
  Check,
  X,
  Clock,
  Folder,
  Database,
  HardDrive,
  AlertCircle,
  CheckCircle2,
  Edit2,
  ChevronRight,
  ChevronDown,
  Layers,
  Smartphone,
  Settings2,
  WifiOff,
  MoreHorizontal,
  FileText,
  Copy,
  Hash,
} from 'lucide-react';
import { ShareDialog } from '@/components/share-dialog';
import { cn, copyToClipboard } from '@/lib/utils';
import { toast } from 'sonner';
import { KnowledgeBase, KnowledgeBaseAccessLevel } from '@/types';
import { KnowledgeItemGrid, KnowledgeItemCard } from './knowledge-items';
import { KnowledgeDocuments } from './knowledge-documents';
import { useMediaQuery } from '@/hooks/use-media-query';
import { PageHeader } from '@/components/layout/page-header';
import {
  projectTreeOptions,
  type ProjectTreeOption,
} from '@/components/layout/project-picker';
import { QueryErrorState } from '@/components/layout/query-error-state';
import { useQueryLoadState } from '@/lib/use-query-load-state';
import { confirmAction } from '@/components/confirm-dialog';
import { uiLocale } from '@/lib/i18n';

/**
 * The KB's effective access level for this session. Mocks and legacy fixtures
 * omit `access_level`; those keep full ('owner') controls.
 */
function kbLevel(kb: KnowledgeBase): KnowledgeBaseAccessLevel {
  return kb.access_level ?? 'owner';
}

const PROPERTIES_OPEN_KEY = 'knowledgeHubPropertiesOpen';
const PROPERTIES_WIDTH_KEY = 'knowledgeHubPropertiesWidth';
const PROPERTIES_MIN_WIDTH = 280;
const PROPERTIES_MAX_WIDTH = 520;
const PROPERTIES_DEFAULT_WIDTH = 340;

function readPropertiesOpen(): boolean {
  try {
    const value = window.localStorage.getItem(PROPERTIES_OPEN_KEY);
    return value === null ? true : value === 'true';
  } catch {
    return true;
  }
}

function persistPropertiesOpen(open: boolean) {
  try {
    window.localStorage.setItem(PROPERTIES_OPEN_KEY, String(open));
  } catch {
    /* best effort */
  }
}

function readPropertiesWidth(): number {
  try {
    const stored = window.localStorage.getItem(PROPERTIES_WIDTH_KEY);
    if (stored === null) return PROPERTIES_DEFAULT_WIDTH;
    const width = Number(stored);
    return Number.isFinite(width)
      ? Math.min(PROPERTIES_MAX_WIDTH, Math.max(PROPERTIES_MIN_WIDTH, width))
      : PROPERTIES_DEFAULT_WIDTH;
  } catch {
    return PROPERTIES_DEFAULT_WIDTH;
  }
}

function persistPropertiesWidth(width: number) {
  try {
    window.localStorage.setItem(PROPERTIES_WIDTH_KEY, String(width));
  } catch {
    /* best effort */
  }
}

/**
 * Index/delete actions shared by the Properties pane and the per-card quick
 * actions menu, so both trigger the same mutations, confirmations and toasts.
 */
function useKbActions(kb: KnowledgeBase, onDeleted?: () => void) {
  const { t } = useTranslation('knowledge');
  const deleteMutation = useDeleteKnowledgeBase();
  const indexMutation = useIndexKnowledgeBase();

  const handleIndex = async () => {
    try {
      await indexMutation.mutateAsync(kb.id);
      toast.success(t('details.indexing.started'));
    } catch (e: any) {
      toast.error(t('details.indexing.failed', { message: e.message }));
    }
  };

  const handleDelete = async () => {
    const confirmed = await confirmAction(t('details.delete.message'), {
      title: t('details.delete.title'),
      confirmLabel: t('common:delete'),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await deleteMutation.mutateAsync(kb.id);
      toast.success(t('details.delete.success'));
      onDeleted?.();
    } catch (e: any) {
      toast.error(t('details.delete.failed', { message: e.message }));
    }
  };

  return { indexMutation, deleteMutation, handleIndex, handleDelete };
}

export function KnowledgeHub() {
  const { t } = useTranslation('knowledge');
  const kbsQuery = useKnowledgeBases();
  const kbs = kbsQuery.data;
  const kbsLoad = useQueryLoadState([kbsQuery], {
    isEmpty: () => kbsQuery.data?.length === 0,
  });
  const vectorStatus = useKnowledgeVectorStatus();
  const routeSearch = useSearch({ from: '/knowledge' });
  const navigate = useNavigate();
  // URL-synced navigation: ?kb=<id> selects a knowledge base and ?doc=<path>
  // opens a document inside it, so Back/Forward and reloads restore the view.
  const selectedKbId = routeSearch.kb ?? null;
  const readingDocPath = routeSearch.doc ?? null;
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [search, setSearch] = useState('');
  const compact = useMediaQuery('(max-width: 1023px)');
  const [mobilePropertiesOpen, setMobilePropertiesOpen] = useState(false);
  // Desktop Properties pane: open/closed and width persist in localStorage.
  const [desktopPropertiesOpen, setDesktopPropertiesOpen] =
    useState(readPropertiesOpen);
  const [propertiesWidth, setPropertiesWidth] = useState(readPropertiesWidth);
  // While a document is open the pane auto-collapses; an explicit Properties
  // toggle in the reader overrides that until the document is closed again.
  const [readerPropertiesOpen, setReaderPropertiesOpen] = useState<
    boolean | null
  >(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const docCrumbRef = useRef<HTMLSpanElement>(null);

  const selectedKb = kbs?.find((k) => k.id === selectedKbId) ?? null;
  const kbMissing = !!selectedKbId && kbsQuery.isSuccess && !selectedKb;
  // Collections search matches the name and the description, case-insensitive.
  const searchQuery = search.trim().toLowerCase();
  const filteredKbs = kbs?.filter(
    (kb) =>
      !searchQuery ||
      kb.name.toLowerCase().includes(searchQuery) ||
      (kb.description ?? '').toLowerCase().includes(searchQuery),
  );
  const noSearchMatch =
    !!kbs && kbs.length > 0 && !!filteredKbs && filteredKbs.length === 0;
  const filesQuery = useKnowledgeFiles(selectedKbId);
  const readingFile =
    selectedKbId && readingDocPath
      ? (filesQuery.data?.find((file) => file.name === readingDocPath) ?? null)
      : null;
  const readingDocTitle = readingDocPath
    ? readingFile?.title || readingDocPath.split('/').pop() || readingDocPath
    : null;
  const propertiesVisible =
    !!selectedKb &&
    (readingDocPath ? (readerPropertiesOpen ?? false) : desktopPropertiesOpen);

  const openKb = useCallback(
    (kbId: string) => {
      void navigate({ to: '/knowledge', search: { kb: kbId } });
    },
    [navigate],
  );
  const closeKb = useCallback(() => {
    void navigate({ to: '/knowledge', search: {} });
  }, [navigate]);
  const openDocument = useCallback(
    (docPath: string) => {
      if (!selectedKbId) return;
      void navigate({
        to: '/knowledge',
        search: { kb: selectedKbId, doc: docPath },
      });
    },
    [navigate, selectedKbId],
  );
  const closeDocument = useCallback(() => {
    if (!selectedKbId) return;
    void navigate({ to: '/knowledge', search: { kb: selectedKbId } });
  }, [navigate, selectedKbId]);

  const toggleProperties = useCallback(() => {
    if (compact) {
      setMobilePropertiesOpen(true);
      return;
    }
    if (readingDocPath) {
      setReaderPropertiesOpen(!(readerPropertiesOpen ?? false));
      return;
    }
    const next = !desktopPropertiesOpen;
    setDesktopPropertiesOpen(next);
    persistPropertiesOpen(next);
  }, [compact, readingDocPath, readerPropertiesOpen, desktopPropertiesOpen]);

  const closeProperties = useCallback(() => {
    if (readingDocPath) {
      setReaderPropertiesOpen(false);
      return;
    }
    setDesktopPropertiesOpen(false);
    persistPropertiesOpen(false);
  }, [readingDocPath]);

  // Leaving the reader (or switching KB) drops the reader-only override, so
  // the persisted desktop preference applies again.
  useEffect(() => {
    setReaderPropertiesOpen(null);
  }, [readingDocPath, selectedKbId]);

  // Unmounting mid-drag (e.g. opening a document) still releases the pointer
  // listeners and the temporary selection lock.
  useEffect(() => () => resizeCleanupRef.current?.(), []);

  const startPropertiesResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      resizeCleanupRef.current?.();
      const handle = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startWidth = propertiesWidth;
      let latestWidth = startWidth;
      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        // The pane sits on the right: dragging its left edge leftwards widens.
        latestWidth = Math.min(
          PROPERTIES_MAX_WIDTH,
          Math.max(
            PROPERTIES_MIN_WIDTH,
            startWidth + startX - moveEvent.clientX,
          ),
        );
        setPropertiesWidth(latestWidth);
      };
      const previousUserSelect = document.body.style.userSelect;
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        window.removeEventListener('blur', onBlur);
        if (handle.hasPointerCapture(pointerId)) {
          handle.releasePointerCapture(pointerId);
        }
        document.body.style.userSelect = previousUserSelect;
        if (resizeCleanupRef.current === cleanup) {
          resizeCleanupRef.current = null;
        }
        persistPropertiesWidth(latestWidth);
      };
      const onUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId === pointerId) cleanup();
      };
      const onBlur = () => cleanup();
      handle.setPointerCapture(pointerId);
      resizeCleanupRef.current = cleanup;
      document.body.style.userSelect = 'none';
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      window.addEventListener('blur', onBlur);
    },
    [propertiesWidth],
  );

  return (
    <div className="flex-1 h-full flex flex-col min-h-0 bg-background">
      <PageHeader
        icon={
          <div className="p-1.5 bg-primary/10 rounded-lg shrink-0">
            <Database className="size-5 text-primary" />
          </div>
        }
        title={
          <span className="flex min-w-0 max-w-full items-center gap-1.5 text-muted-foreground flex-wrap">
            <button
              onClick={closeKb}
              className={cn(
                'hover:text-foreground transition-colors font-bold whitespace-nowrap',
                selectedKb &&
                  'text-muted-foreground/70 hover:text-foreground font-medium',
              )}
            >
              {t('hub.title')}
            </button>
            {selectedKb && (
              <>
                <ChevronRight className="size-3.5 shrink-0 opacity-60" />
                {readingDocPath ? (
                  <button
                    onClick={closeDocument}
                    className="min-w-0 max-w-full truncate text-muted-foreground/70 hover:text-foreground font-medium transition-colors"
                  >
                    {selectedKb.name}
                  </button>
                ) : (
                  <span className="min-w-0 max-w-full font-semibold text-foreground truncate">
                    {selectedKb.name}
                  </span>
                )}
              </>
            )}
            {selectedKb && readingDocPath && (
              <>
                <ChevronRight className="size-3.5 shrink-0 opacity-60" />
                <Tooltip content={readingDocPath} whenClipped={docCrumbRef}>
                  <span
                    ref={docCrumbRef}
                    className="min-w-0 max-w-full font-semibold text-foreground truncate"
                  >
                    {readingDocTitle}
                  </span>
                </Tooltip>
              </>
            )}
          </span>
        }
        subtitle={
          selectedKb
            ? selectedKb.description || t('hub.kbSubtitleFallback')
            : t('hub.subtitle')
        }
      >
        {selectedKb ? (
          <Button
            variant="outline"
            className="gap-2 h-9"
            aria-expanded={compact ? mobilePropertiesOpen : propertiesVisible}
            onClick={toggleProperties}
          >
            <Settings2 className="size-4" /> {t('hub.properties')}
          </Button>
        ) : (
          <>
            <SearchInput
              aria-label={t('hub.search.label')}
              placeholder={t('hub.search.placeholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              // Sized for the single-row header (md+) but allowed to shrink
              // down to min-w-24 when the row is crowded; below sm the search
              // fills the stacked actions row.
              wrapperClassName="flex-1 sm:w-48 sm:min-w-24 xl:w-64"
            />
            <KnowledgeVectorStatusBadge
              status={vectorStatus.data}
              isLoading={vectorStatus.isLoading}
              hasError={!!vectorStatus.error}
            />
            <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
              <DialogTrigger asChild>
                <Button className="gap-2 h-9 shrink-0">
                  <Plus className="size-4" />
                  <span className="hidden xl:inline">{t('hub.newKb')}</span>
                  <span className="inline xl:hidden">
                    {t('hub.newKbShort')}
                  </span>
                </Button>
              </DialogTrigger>
              <CreateKbDialog onSuccess={() => setIsCreateOpen(false)} />
            </Dialog>
          </>
        )}
      </PageHeader>

      <div className="flex-1 flex overflow-hidden relative">
        {selectedKb ? (
          <KnowledgeDocuments
            key={selectedKb.id}
            kbId={selectedKb.id}
            accessLevel={kbLevel(selectedKb)}
            readingDocPath={readingDocPath}
            onOpenDocument={openDocument}
            onCloseDocument={closeDocument}
          />
        ) : kbMissing ? (
          <div
            data-ui="knowledge-kb-not-found"
            className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <AlertCircle
              className="size-10 text-muted-foreground opacity-30"
              aria-hidden
            />
            <h3 className="text-lg font-medium">{t('hub.notFound.title')}</h3>
            <p className="text-sm text-muted-foreground max-w-sm">
              {t('hub.notFound.description')}
            </p>
            <Button variant="outline" onClick={closeKb}>
              {t('hub.notFound.action')}
            </Button>
          </div>
        ) : selectedKbId && kbsQuery.isPending ? (
          // A ?kb= deep link while the knowledge base list is still loading.
          <div className="flex-1 flex flex-col items-center justify-center h-64 text-muted-foreground">
            <Loader2
              className="size-8 animate-spin mb-4 opacity-50"
              aria-hidden
            />
            <p>{t('hub.loading')}</p>
          </div>
        ) : (
          <ScrollArea
            data-ui="knowledge-collections"
            className="flex-1 min-w-0 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full"
          >
            <div className="p-4 sm:p-6">
              {kbsLoad.phase === 'loading' ? (
                <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
                  <Loader2
                    className="size-8 animate-spin mb-4 opacity-50"
                    aria-hidden
                  />
                  <p>{t('hub.loading')}</p>
                </div>
              ) : kbsLoad.phase === 'error' ? (
                <div
                  className="flex h-64"
                  data-ui="knowledge-collections-error"
                >
                  <QueryErrorState
                    title={t('hub.loadError.title')}
                    error={kbsLoad.error}
                    onRetry={kbsLoad.retry}
                    isRetrying={kbsLoad.isRetrying}
                  />
                </div>
              ) : kbsLoad.phase === 'empty' ? (
                <div className="flex flex-col items-center justify-center h-64 border-2 border-dashed border-border rounded-xl bg-accent/20">
                  <Book className="size-12 text-muted-foreground mb-4 opacity-30" />
                  <h3 className="text-lg font-medium">
                    {t('hub.empty.title')}
                  </h3>
                  <p className="text-sm text-muted-foreground mb-6">
                    {t('hub.empty.description')}
                  </p>
                  <Button
                    variant="outline"
                    onClick={() => setIsCreateOpen(true)}
                  >
                    {t('hub.empty.action')}
                  </Button>
                </div>
              ) : (
                <>
                  {kbsLoad.staleError && (
                    <div
                      role="alert"
                      className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                    >
                      <span className="min-w-0">
                        {t('hub.loadError.refreshFailed', {
                          message: kbsLoad.staleError.message,
                        })}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        disabled={kbsLoad.isRetrying}
                        onClick={kbsLoad.retry}
                      >
                        {kbsLoad.isRetrying && (
                          <Loader2 className="animate-spin" aria-hidden />
                        )}
                        {t('common:retry')}
                      </Button>
                    </div>
                  )}
                  {noSearchMatch ? (
                    <div
                      data-ui="knowledge-collections-empty-search"
                      role="status"
                      className="flex flex-col items-center justify-center h-64 border-2 border-dashed border-border rounded-xl bg-accent/20 text-center p-6 gap-3"
                    >
                      <Book className="size-10 text-muted-foreground opacity-30" />
                      <h3 className="text-lg font-medium">
                        {t('hub.noSearchResults.title')}
                      </h3>
                      <p className="text-sm text-muted-foreground max-w-sm">
                        {t('hub.noSearchResults.description', {
                          query: search.trim(),
                        })}
                      </p>
                      <Button variant="outline" onClick={() => setSearch('')}>
                        {t('hub.noSearchResults.clear')}
                      </Button>
                    </div>
                  ) : (
                    <KnowledgeItemGrid>
                      {filteredKbs?.map((kb) => (
                        <KnowledgeItemCard
                          key={kb.id}
                          data-ui="knowledge-collection"
                          data-kb-id={kb.id}
                          role="button"
                          tabIndex={0}
                          aria-label={t('hub.card.open', { name: kb.name })}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              openKb(kb.id);
                            }
                          }}
                          className="group cursor-pointer select-none outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => openKb(kb.id)}
                        >
                          <CardContent className="p-3 sm:p-4 flex flex-col justify-between h-full">
                            <div className="flex items-start justify-between gap-3 min-w-0">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div className="p-1.5 bg-primary/10 rounded group-hover:bg-primary/20 transition-colors shrink-0">
                                  <Book className="size-4 text-primary" />
                                </div>
                                <div className="min-w-0">
                                  <CardTitle className="text-sm font-semibold line-clamp-2 break-words [overflow-wrap:anywhere] group-hover:text-primary transition-colors leading-snug">
                                    {kb.name}
                                  </CardTitle>
                                  <Badge
                                    variant="outline"
                                    className="text-[9px] px-1 py-0 h-4 uppercase font-semibold border-muted-foreground/30 text-muted-foreground mt-0.5 select-none"
                                  >
                                    {kb.last_indexed_at
                                      ? t('hub.card.indexed')
                                      : t('hub.card.draft')}
                                  </Badge>
                                </div>
                              </div>
                              <KbCardActions kb={kb} />
                            </div>

                            <p className="text-xs text-muted-foreground line-clamp-1 mt-2 mb-2">
                              {kb.description || t('hub.card.noDescription')}
                            </p>

                            <div className="flex flex-wrap gap-2 items-center justify-between border-t border-border/40 pt-2 mt-auto">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
                                <div className="flex items-center gap-1">
                                  <Clock className="size-3 shrink-0" />
                                  {new Date(kb.created_at).toLocaleDateString(
                                    uiLocale(),
                                  )}
                                </div>
                                {kb.last_indexed_at && (
                                  <div className="flex items-center gap-1">
                                    <RefreshCw className="size-3 shrink-0" />
                                    {/* Date + short time, so an older index
                                        never reads as "today at 14:22". */}
                                    {new Date(
                                      kb.last_indexed_at,
                                    ).toLocaleString(uiLocale(), {
                                      dateStyle: 'short',
                                      timeStyle: 'short',
                                    })}
                                  </div>
                                )}
                                {kb.document_count !== undefined && (
                                  <div
                                    className="flex items-center gap-1"
                                    data-ui="knowledge-card-document-count"
                                  >
                                    <FileText className="size-3 shrink-0" />
                                    {t('hub.card.documentCount', {
                                      count: kb.document_count,
                                    })}
                                  </div>
                                )}
                                {kb.share_count !== undefined && (
                                  <div
                                    className="flex items-center gap-1"
                                    data-ui="knowledge-card-share-count"
                                  >
                                    <Share2 className="size-3 shrink-0" />
                                    {t('hub.card.shareCount', {
                                      count: kb.share_count,
                                    })}
                                  </div>
                                )}
                              </div>
                            </div>
                          </CardContent>
                        </KnowledgeItemCard>
                      ))}
                    </KnowledgeItemGrid>
                  )}
                </>
              )}
            </div>
          </ScrollArea>
        )}
        {selectedKb && !compact && propertiesVisible && (
          // Unclipped wrapper owning the width, so the 8px grab strip of the
          // handle stays grabbable; the aside drops its own border-l and the
          // handle's 3px line provides the edge (ml-px keeps 1px to the
          // adjacent scroll container).
          <div
            className="relative shrink-0 ml-px min-h-0"
            style={{ width: propertiesWidth }}
          >
            <ResizeHandle
              data-ui="knowledge-properties-resize"
              aria-label={t('hub.propertiesResize')}
              onPointerDown={startPropertiesResize}
              className="left-0"
            />
            <aside
              data-ui="knowledge-properties"
              data-kb-id={selectedKb.id}
              className="h-full w-full bg-background flex flex-col overflow-hidden min-h-0"
            >
              <KbDetails
                key={selectedKb.id}
                kb={selectedKb}
                onClose={closeProperties}
                onDeleted={closeKb}
              />
            </aside>
          </div>
        )}
        {selectedKb && compact && (
          <Dialog
            open={mobilePropertiesOpen}
            onOpenChange={setMobilePropertiesOpen}
          >
            <DialogContent
              data-ui="knowledge-properties-mobile"
              data-kb-id={selectedKb.id}
              showCloseButton={false}
              aria-describedby={undefined}
              className="p-0 gap-0 h-[85dvh] flex flex-col overflow-hidden"
            >
              <DialogTitle className="sr-only">
                {t('hub.propertiesDialogTitle')}
              </DialogTitle>
              <KbDetails
                key={selectedKb.id}
                kb={selectedKb}
                onClose={() => setMobilePropertiesOpen(false)}
                onDeleted={() => {
                  setMobilePropertiesOpen(false);
                  closeKb();
                }}
              />
            </DialogContent>
          </Dialog>
        )}
      </div>
    </div>
  );
}

/**
 * The `...` quick-actions menu on a KB card. Every event that could bubble to
 * the card (which opens the KB on click/Enter/Space) is stopped, so using the
 * menu never navigates into the KB.
 */
function KbCardActions({ kb }: { kb: KnowledgeBase }) {
  const { t } = useTranslation('knowledge');
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const { indexMutation, deleteMutation, handleIndex, handleDelete } =
    useKbActions(kb);
  // Access-level gating: owner gets every action, editor may only index,
  // viewer gets no quick menu at all (the card itself stays openable).
  const level = kbLevel(kb);
  const isOwner = level === 'owner';
  const canIndex = level !== 'viewer';

  // The card is role="button" with its own click/Enter/Space open handler.
  // Portals bubble events through the React tree, so the trigger, the menu
  // content and the dialogs all stop propagation or the card would open.
  const stopCardClick = (event: SyntheticEvent) => {
    event.stopPropagation();
  };
  const stopCardKeys = (event: ReactKeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  };

  if (!isOwner && !canIndex) return null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            className="shrink-0 text-muted-foreground opacity-70 hover:opacity-100 group-hover:opacity-100"
            aria-label={t('hub.card.actions', { name: kb.name })}
            onClick={stopCardClick}
            onKeyDown={stopCardKeys}
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-44"
          onClick={stopCardClick}
          onKeyDown={stopCardKeys}
        >
          {isOwner && (
            <DropdownMenuItem onSelect={() => setIsEditOpen(true)}>
              <Edit2 />
              {t('hub.card.menu.edit')}
            </DropdownMenuItem>
          )}
          {isOwner && (
            <DropdownMenuItem onSelect={() => setIsShareOpen(true)}>
              <Share2 />
              {t('hub.card.menu.share')}
            </DropdownMenuItem>
          )}
          {canIndex && (
            <DropdownMenuItem
              onSelect={() => void handleIndex()}
              disabled={indexMutation.isPending}
            >
              <RefreshCw />
              {kb.last_indexed_at
                ? t('hub.card.menu.reindex')
                : t('hub.card.menu.index')}
            </DropdownMenuItem>
          )}
          {isOwner && (
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => void handleDelete()}
              disabled={deleteMutation.isPending}
            >
              <Trash2 />
              {t('common:delete')}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {isOwner && (
        <div
          className="contents"
          onClick={stopCardClick}
          onKeyDown={stopCardKeys}
        >
          <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
            <EditKbDialog kb={kb} onSuccess={() => setIsEditOpen(false)} />
          </Dialog>
          <ShareDialog
            open={isShareOpen}
            onOpenChange={setIsShareOpen}
            target={{ kind: 'kb', kbId: kb.id, label: kb.name }}
          />
        </div>
      )}
    </>
  );
}

function KnowledgeVectorStatusBadge({
  status,
  isLoading,
  hasError,
}: {
  status: { enabled: boolean; available: boolean; status: string } | undefined;
  isLoading: boolean;
  hasError: boolean;
}) {
  const { t } = useTranslation('knowledge');
  const unavailable = hasError || status?.status === 'unavailable';
  const disabled = status?.status === 'disabled';
  const label = isLoading
    ? t('hub.vector.checking')
    : hasError
      ? t('hub.vector.statusUnavailable')
      : disabled
        ? t('hub.vector.disabled')
        : unavailable
          ? t('hub.vector.unavailable')
          : t('hub.vector.connected');
  const Icon = isLoading
    ? RefreshCw
    : unavailable || disabled
      ? WifiOff
      : CheckCircle2;

  return (
    <Tooltip content={label}>
      <div
        data-ui="knowledge-vector-status"
        data-status={
          isLoading ? 'loading' : hasError ? 'unknown' : status?.status
        }
        role="status"
        aria-label={label}
        className={cn(
          'inline-flex h-9 md:h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs whitespace-nowrap',
          isLoading && 'border-border text-muted-foreground',
          !isLoading &&
            !unavailable &&
            !disabled &&
            'border-green-500/20 bg-green-500/5 text-green-700 dark:text-green-400',
          !isLoading &&
            (unavailable || disabled) &&
            'border-amber-500/20 bg-amber-500/5 text-amber-800 dark:text-amber-400',
        )}
      >
        <Icon
          className={cn('size-3.5 shrink-0', isLoading && 'animate-spin')}
        />
        {/* Full label only from xl up, where the single-row header has room;
            at sm–xl the badge is icon-only (the label stays in the tooltip and
            aria-label) so the actions row cannot squeeze the title. */}
        <span className="hidden xl:inline">{label}</span>
        <span className="sm:hidden">
          {isLoading
            ? t('hub.vector.shortChecking')
            : unavailable || disabled
              ? t('hub.vector.shortFallback')
              : t('hub.vector.shortConnected')}
        </span>
      </div>
    </Tooltip>
  );
}

export function CreateKbDialog({ onSuccess }: { onSuccess: () => void }) {
  // The form lives inside DialogContent, which unmounts while closed, so its
  // state starts empty on every open and abandoned input never reappears.
  return (
    <DialogContent className="sm:max-w-[425px]">
      <KbForm onSuccess={onSuccess} />
    </DialogContent>
  );
}

export function EditKbDialog({
  kb,
  onSuccess,
}: {
  kb: any;
  onSuccess: () => void;
}) {
  // The form lives inside DialogContent, which unmounts while closed, so its
  // state is re-initialised from the KB on every open.
  return (
    <DialogContent className="sm:max-w-[425px]">
      <KbForm kb={kb} onSuccess={onSuccess} />
    </DialogContent>
  );
}

function KbForm({
  kb,
  onSuccess,
}: {
  kb?: KnowledgeBase;
  onSuccess: () => void;
}) {
  const { t } = useTranslation('knowledge');
  const isEdit = !!kb;
  const [name, setName] = useState(kb?.name ?? '');
  const [description, setDescription] = useState(kb?.description ?? '');
  const createMutation = useCreateKnowledgeBase();
  const updateMutation = useUpdateKnowledgeBase();
  const mutation = isEdit ? updateMutation : createMutation;
  const nameId = useId();
  const descriptionId = useId();
  const trimmedName = name.trim();

  const handleSubmit = async () => {
    if (!trimmedName) return;
    try {
      if (isEdit) {
        await updateMutation.mutateAsync({
          id: kb.id,
          data: { name: trimmedName, description: description.trim() || null },
        });
        toast.success(t('edit.success'));
      } else {
        await createMutation.mutateAsync({
          name: trimmedName,
          description: description.trim() || null,
        });
        toast.success(t('create.success'));
      }
      onSuccess();
    } catch (e: any) {
      toast.error(
        isEdit
          ? t('edit.failed', { message: e.message || t('unknownError') })
          : t('create.failed', { message: e.message || t('unknownError') }),
      );
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {isEdit ? t('edit.title') : t('create.title')}
        </DialogTitle>
      </DialogHeader>
      <div className="grid gap-4 py-4">
        <div className="grid gap-2">
          <label htmlFor={nameId} className="text-sm font-medium">
            {t('form.name')}
          </label>
          <Input
            id={nameId}
            placeholder={t('form.namePlaceholder')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <label htmlFor={descriptionId} className="text-sm font-medium">
            {t('form.description')}
          </label>
          <Textarea
            id={descriptionId}
            placeholder={t('form.descriptionPlaceholder')}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </div>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t('common:cancel')}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={mutation.isPending || !trimmedName}>
          {mutation.isPending ? (
            <Loader2 className="size-4 animate-spin mr-2" aria-hidden />
          ) : isEdit ? (
            <Check className="size-4 mr-2" />
          ) : (
            <Plus className="size-4 mr-2" />
          )}
          {isEdit ? t('edit.submit') : t('create.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}

function KbDetails({
  kb,
  onClose,
  onDeleted,
}: {
  kb: KnowledgeBase;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation('knowledge');
  const { indexMutation, deleteMutation, handleIndex, handleDelete } =
    useKbActions(kb, onDeleted);
  const { data: projects } = useProjects();
  const { data: sharedGroups } = useKnowledgeShares(kb.id);
  const shareMutation = useShareKnowledgeBase();
  const unshareMutation = useUnshareKnowledgeBase();
  const {
    data: files,
    isError: filesFailed,
    isPending: filesPending,
  } = useKnowledgeFiles(kb.id);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [sharingOpen, setSharingOpen] = useState(true);
  // Access-level gating: owner-only controls (metadata edit, user sharing,
  // project-share toggles, destroy); editor may also index; viewer is
  // read-only and gets a quiet indicator instead of broken write buttons.
  const level = kbLevel(kb);
  const isOwner = level === 'owner';
  const canIndex = level !== 'viewer';

  const copyKbId = async () => {
    const ok = await copyToClipboard(kb.id);
    if (ok) toast.success(t('messageActions.copied'));
    else toast.error(t('messageActions.copyFailed'));
  };

  const toggleShare = async (group_folder: string, isShared: boolean) => {
    if (!isOwner) return;
    try {
      if (isShared) {
        await unshareMutation.mutateAsync({ id: kb.id, group_folder });
        toast.info(t('details.sharing.removed'));
      } else {
        await shareMutation.mutateAsync({ id: kb.id, group_folder });
        toast.success(t('details.sharing.granted'));
      }
    } catch (e: any) {
      toast.error(t('details.sharing.failed', { message: e.message }));
    }
  };

  // Full multi-level hierarchy in tree order (projectTreeOptions), so deeply
  // nested projects appear indented instead of being dropped after one level.
  const treeOptions = projectTreeOptions(projects ?? []);

  return (
    <div className="h-full flex flex-col overflow-hidden min-h-0 bg-background">
      <div className="px-4 sm:px-6 py-4 border-b border-border flex items-center justify-between bg-background shrink-0 gap-3">
        <h3 className="font-bold text-base sm:text-lg flex items-center gap-2 min-w-0 flex-1 truncate">
          <Book className="size-4 text-primary shrink-0" />
          <span className="truncate">{t('details.title')}</span>
          {level === 'viewer' && (
            <Badge
              variant="outline"
              className="text-[9px] px-1 py-0 h-4 uppercase font-semibold border-muted-foreground/30 text-muted-foreground select-none shrink-0"
            >
              {t('details.readOnly')}
            </Badge>
          )}
        </h3>
        <div className="flex items-center gap-1 shrink-0">
          {isOwner && (
            <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
              <DialogTrigger asChild>
                <Tooltip content={t('details.editMetadata')}>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={t('details.editMetadata')}
                  >
                    <Edit2 className="size-3.5" />
                  </Button>
                </Tooltip>
              </DialogTrigger>
              <EditKbDialog kb={kb} onSuccess={() => setIsEditOpen(false)} />
            </Dialog>
          )}
          {isOwner && (
            <Tooltip content={t('details.share')}>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('details.share')}
                onClick={() => setIsShareOpen(true)}
              >
                <Share2 className="size-3.5" />
              </Button>
            </Tooltip>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('details.closeProperties')}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>
      {isOwner && (
        <ShareDialog
          open={isShareOpen}
          onOpenChange={setIsShareOpen}
          target={{ kind: 'kb', kbId: kb.id, label: kb.name }}
        />
      )}

      <ScrollArea className="flex-1 min-h-0 min-w-0 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full">
        <div className="p-4 sm:p-6 space-y-8 sm:space-y-10">
          {/* Indexing Section */}
          <section>
            <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-4 flex items-center gap-2">
              <RefreshCw className="size-3.5 text-primary" />
              {t('details.indexing.heading')}
            </h4>
            <div className="space-y-4">
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('details.indexing.description')}
              </p>
              {canIndex && (
                <Button
                  onClick={handleIndex}
                  disabled={indexMutation.isPending || !files?.length}
                  variant="secondary"
                  className="w-full gap-2"
                >
                  {indexMutation.isPending ? (
                    <RefreshCw className="size-4 animate-spin" />
                  ) : (
                    <RefreshCw className="size-4" />
                  )}
                  {kb.last_indexed_at
                    ? t('details.indexing.reindex')
                    : t('details.indexing.start')}
                </Button>
              )}
              {kb.last_indexed_at && (
                // Translucent green tint reads on both themes.
                <div className="flex items-center justify-center gap-2 text-[10px] text-muted-foreground bg-green-500/5 py-2 rounded-lg border border-green-500/10">
                  <Badge
                    variant="outline"
                    className="px-1 py-0 h-4 bg-green-500/10 text-green-700 dark:text-green-500 border-green-500/20"
                  >
                    {t('details.indexing.synced')}
                  </Badge>
                  <span>
                    {t('details.indexing.lastIndexed', {
                      date: new Date(kb.last_indexed_at).toLocaleString(
                        uiLocale(),
                      ),
                    })}
                  </span>
                </div>
              )}
              {canIndex && !files?.length && !filesPending && (
                <div className="flex items-center gap-2 p-3 rounded-lg bg-amber-500/5 border border-amber-500/10 text-amber-800 dark:text-amber-500 text-[10px]">
                  <AlertCircle className="size-3.5 shrink-0" />
                  <span>
                    {filesFailed && !files
                      ? t('details.indexing.filesFailed')
                      : t('details.indexing.noFiles')}
                  </span>
                </div>
              )}
            </div>
          </section>

          <section>
            <button
              onClick={() => setSharingOpen(!sharingOpen)}
              className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-4 flex items-center gap-2 hover:text-foreground transition-colors"
            >
              {sharingOpen ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
              <Share2 className="size-3.5 text-primary" />
              {t('details.sharing.heading')}
            </button>
            {sharingOpen && (
              <div className="space-y-4">
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {t('details.sharing.description')}
                </p>
                <div className="space-y-1">
                  {treeOptions.map((project) => (
                    <ProjectShareItem
                      key={project.id}
                      project={project}
                      isShared={sharedGroups?.includes(project.folder)}
                      readOnly={!isOwner}
                      onToggle={toggleShare}
                    />
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="pt-4 border-t border-border">
            <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-4 flex items-center gap-2">
              <Settings2 className="size-3.5 text-primary" />
              {t('details.advanced.heading')}
            </h4>
            <div className="p-3 rounded-lg bg-secondary/30 border border-border/50 mb-6">
              <p className="text-[10px] font-bold text-muted-foreground uppercase mb-1 flex items-center gap-1">
                <Hash className="size-3" />
                {t('details.advanced.kbId')}
              </p>
              <div className="flex items-center gap-1.5">
                <p className="text-[10px] font-mono break-all text-muted-foreground flex-1 min-w-0 select-all">
                  {kb.id}
                </p>
                <Tooltip content={t('details.advanced.copyId')}>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="shrink-0"
                    aria-label={t('details.advanced.copyId')}
                    onClick={() => void copyKbId()}
                  >
                    <Copy className="size-3" />
                  </Button>
                </Tooltip>
              </div>
            </div>
            {kb.folder_path && (
              <div className="p-3 rounded-lg bg-secondary/30 border border-border/50 group/path mb-6">
                <p className="text-[10px] font-bold text-muted-foreground uppercase mb-1 flex items-center gap-1">
                  <HardDrive className="size-3" />
                  {t('details.advanced.hostPath')}
                </p>
                <p className="text-[10px] font-mono break-all text-muted-foreground group-hover/path:text-foreground transition-colors">
                  {kb.folder_path}
                </p>
              </div>
            )}
            {isOwner && (
              <Button
                variant="ghost"
                className="w-full text-destructive hover:bg-destructive/10 hover:text-destructive gap-2 text-xs"
                onClick={handleDelete}
                disabled={deleteMutation.isPending}
              >
                <Trash2 className="size-3.5" />
                {t('details.advanced.destroy')}
              </Button>
            )}
          </section>
        </div>
      </ScrollArea>
    </div>
  );
}

function ProjectShareItem({
  project,
  isShared,
  readOnly = false,
  onToggle,
}: {
  project: ProjectTreeOption;
  isShared?: boolean;
  /** Non-owners see the shared projects as a read-only list. */
  readOnly?: boolean;
  onToggle: (folder: string, shared: boolean) => void;
}) {
  const Icon = project.settings?.isParent
    ? Layers
    : project.jid
      ? Smartphone
      : Folder;
  const iconColor = project.settings?.isParent
    ? 'text-purple-700 dark:text-purple-400'
    : project.jid
      ? 'text-blue-700 dark:text-blue-400'
      : 'text-yellow-800 dark:text-yellow-400';

  return (
    <label
      className={cn(
        'flex items-center gap-2.5 p-2 rounded-lg border transition-colors',
        readOnly ? 'cursor-default' : 'cursor-pointer',
        isShared
          ? 'bg-primary/5 border-primary/20'
          : 'bg-background border-border hover:bg-accent/50',
      )}
      style={{ marginLeft: `${project.depth * 1.125}rem` }}
    >
      <Checkbox
        checked={!!isShared}
        disabled={readOnly}
        onCheckedChange={(checked) => {
          if (!readOnly) onToggle(project.folder, !checked);
        }}
        onKeyDown={(event) => {
          // Radix swallows Enter on its checkbox button (it preventDefaults
          // the keydown, cancelling the native click), so toggle here; Space
          // keeps the native button behavior. preventDefault keeps the keydown
          // from also producing a click, so the toggle fires exactly once.
          if (event.key === 'Enter' && !readOnly) {
            event.preventDefault();
            onToggle(project.folder, !!isShared);
          }
        }}
        aria-label={project.name}
      />
      <div
        className={cn(
          'p-1.5 rounded-md shadow-sm transition-colors shrink-0',
          isShared ? 'bg-primary/20' : 'bg-secondary',
        )}
      >
        <Icon
          className={cn('size-3.5', isShared ? 'text-primary' : iconColor)}
        />
      </div>
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-xs font-medium',
          isShared ? 'text-primary' : 'text-foreground',
        )}
      >
        {project.name}
      </span>
    </label>
  );
}
