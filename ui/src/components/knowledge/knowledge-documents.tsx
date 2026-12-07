import { useState, useRef, useEffect, lazy, Suspense, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  useKnowledgeFiles,
  useUploadKnowledgeFile,
  useDeleteKnowledgeFile,
  useKnowledgeTags,
  useKnowledgeSearch,
} from '@/hooks/use-knowledge';
import {
  apiFetch,
  getNativeBinaryDataUrl,
  knowledgeThumbnailUrl,
  type KnowledgeFile,
} from '@/lib/api';
import { KnowledgeItemGrid, KnowledgeItemCard } from './knowledge-items';
import { KnowledgeSourceLink } from './knowledge-source-link';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { FieldRow } from '@/components/ui/field-row';
import { QueryErrorState } from '@/components/layout/query-error-state';
import { SearchInput } from '@/components/ui/search-input';
import { Select, SelectItem } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  FileText,
  Upload,
  Loader2,
  Folder,
  Info,
  LayoutGrid,
  List,
  Tags,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { useQueryLoadState } from '@/lib/use-query-load-state';
import { cn } from '@/lib/utils';
import type { KnowledgeBaseAccessLevel } from '@/types';
import {
  KnowledgeDocumentTagEditor,
  KnowledgeTagFilter,
} from './document-tags';
import { confirmAction } from '@/components/confirm-dialog';
import { uiLocale } from '@/lib/i18n';

const KnowledgeDocumentReader = lazy(
  () => import('./knowledge-document-reader'),
);

type DocumentsView = 'grid' | 'list';
type DocumentsSort = 'name' | 'added' | 'published' | 'size';

const DOCUMENTS_VIEW_KEY = 'knowledgeDocumentsView';
const DOCUMENTS_SORT_KEY = 'knowledgeDocumentsSort';

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function persistStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* best effort */
  }
}

function readDocumentsView(): DocumentsView {
  return readStored(DOCUMENTS_VIEW_KEY) === 'list' ? 'list' : 'grid';
}

function readDocumentsSort(): DocumentsSort {
  const stored = readStored(DOCUMENTS_SORT_KEY);
  return stored === 'added' || stored === 'published' || stored === 'size'
    ? stored
    : 'name';
}

type UploadFailure = { name: string; reason: string };
type DroppedUpload = { file: File; relativeName: string };

const MAX_LISTED_UPLOAD_FAILURES = 3;

const uploadFailureReason = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** Truncated text gets a Tooltip that shows only while the text is clipped. */
function ClippedText({
  text,
  tag,
  className,
  children,
}: {
  text: string;
  tag: 'h3' | 'p' | 'span';
  className?: string;
  children: React.ReactNode;
}) {
  const ref = useRef<any>(null);
  const Component = tag;
  return (
    <Tooltip content={text} whenClipped={ref}>
      <Component ref={ref} className={className}>
        {children}
      </Component>
    </Tooltip>
  );
}

function formatUploadFailures(
  failures: UploadFailure[],
  t: TFunction<'knowledge'>,
): {
  title: string;
  description?: string;
} {
  if (failures.length === 1) {
    return {
      title: t('documents.uploadResult.failedOne', {
        name: failures[0].name,
        reason: failures[0].reason,
      }),
    };
  }
  const lines = failures
    .slice(0, MAX_LISTED_UPLOAD_FAILURES)
    .map(({ name, reason }) => `${name}: ${reason}`);
  const hidden = failures.length - lines.length;
  if (hidden > 0)
    lines.push(t('documents.uploadResult.andMore', { count: hidden }));
  return {
    title: t('documents.uploadResult.failedMany', { count: failures.length }),
    description: lines.join('\n'),
  };
}

export function KnowledgeDocuments({
  kbId,
  accessLevel,
  readingDocPath,
  onOpenDocument,
  onCloseDocument,
}: {
  kbId: string;
  /**
   * Caller's effective access on this KB. 'viewer' is read-only (no upload,
   * drag-drop, tag edit or delete); omitted (mocks/legacy) means 'owner'.
   */
  accessLevel?: KnowledgeBaseAccessLevel;
  /** Deep-linked/controlled open document (route `doc` param); null shows the list. */
  readingDocPath: string | null;
  onOpenDocument: (path: string) => void;
  onCloseDocument: () => void;
}) {
  const { t } = useTranslation('knowledge');
  // editor and owner may manage documents; viewer is read-only.
  const canEditDocuments = (accessLevel ?? 'owner') !== 'viewer';
  const filesQuery = useKnowledgeFiles(kbId);
  const files = filesQuery.data;
  const filesLoad = useQueryLoadState([filesQuery], {
    isEmpty: () => filesQuery.data?.length === 0,
  });
  const filesUnavailable = filesLoad.phase === 'error';
  const uploadMutation = useUploadKnowledgeFile();
  const deleteFileMutation = useDeleteKnowledgeFile();
  const { data: tagSuggestions = [], isError: tagsFailed } =
    useKnowledgeTags(kbId);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [searchInput, setSearchInput] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [verifySearch, setVerifySearch] = useState(false);
  const [editingTags, setEditingTags] = useState<KnowledgeFile | null>(null);
  // Grid/List and sort persist per device; the drop zone and cards keep their
  // data-ui hooks in both views.
  const [view, setViewState] = useState<DocumentsView>(readDocumentsView);
  const [sort, setSortState] = useState<DocumentsSort>(readDocumentsSort);
  // Live upload progress shown in the Upload button; total 0 means the count
  // is not known upfront (folder drops) and only the spinner is shown.
  const [uploadProgress, setUploadProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const setView = (next: DocumentsView) => {
    setViewState(next);
    persistStored(DOCUMENTS_VIEW_KEY, next);
  };
  const setSort = (next: DocumentsSort) => {
    setSortState(next);
    persistStored(DOCUMENTS_SORT_KEY, next);
  };
  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.some((selected) => selected.toLowerCase() === tag.toLowerCase())
        ? prev.filter(
            (selected) => selected.toLowerCase() !== tag.toLowerCase(),
          )
        : [...prev, tag],
    );
  };
  // Resolved from the loaded files so a deep-linked ?doc= path opens the same
  // document as a click; null while the list is still loading or when the
  // path no longer exists (the list below then shows a fallback notice).
  const readingFile =
    readingDocPath && files
      ? (files.find((file) => file.name === readingDocPath) ?? null)
      : null;
  const docMissing = !!readingDocPath && filesQuery.isSuccess && !readingFile;
  const searchQuery = useKnowledgeSearch(
    kbId,
    submittedSearch,
    selectedTags,
    verifySearch,
  );
  const isSearching = submittedSearch.length > 0;
  // While the input has text but no content search was submitted, the list is
  // filtered client-side by filename/title/description for instant feedback.
  const listFilter = !isSearching ? searchInput.trim().toLowerCase() : '';
  const visibleFiles = files?.filter(
    (file) =>
      selectedTags.every((selected) =>
        file.tags.some((tag) => tag.toLowerCase() === selected.toLowerCase()),
      ) &&
      (!listFilter ||
        file.name.toLowerCase().includes(listFilter) ||
        (file.title ?? '').toLowerCase().includes(listFilter) ||
        (file.description ?? '').toLowerCase().includes(listFilter)),
  );
  const sortedFiles = useMemo(() => {
    const list = [...(visibleFiles ?? [])];
    switch (sort) {
      case 'added':
        list.sort(
          (a, b) =>
            new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime(),
        );
        break;
      case 'published':
        list.sort(
          (a, b) =>
            new Date(b.publishedAt ?? 0).getTime() -
            new Date(a.publishedAt ?? 0).getTime(),
        );
        break;
      case 'size':
        list.sort((a, b) => b.size - a.size);
        break;
      default:
        list.sort((a, b) =>
          (a.title || a.name).localeCompare(b.title || b.name, uiLocale(), {
            sensitivity: 'base',
          }),
        );
    }
    return list;
  }, [visibleFiles, sort]);
  const handleSearchInputChange = (value: string) => {
    setSearchInput(value);
    // Emptying the box leaves content-search results immediately.
    if (!value) setSubmittedSearch('');
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Drag-enter/leave depth: entering a child card inside the drop zone must
  // not drop the highlight, so the counter only clears at the outer edge (or
  // on drop).
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const bumpUploadProgress = () =>
    setUploadProgress((prev) =>
      prev ? { ...prev, done: prev.done + 1 } : prev,
    );
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = e.target.files;
    if (!selectedFiles || selectedFiles.length === 0) return;

    const fileList = Array.from(selectedFiles);
    let successCount = 0;
    const failures: UploadFailure[] = [];
    setUploadProgress({ done: 0, total: fileList.length });

    for (const file of fileList) {
      const reader = new FileReader();
      const uploadPromise = new Promise<void>((resolve, reject) => {
        reader.onload = async () => {
          const base64 = (reader.result as string).split(',')[1];
          try {
            await uploadMutation.mutateAsync({
              id: kbId,
              name: file.name,
              content: base64,
            });
            successCount++;
            resolve();
          } catch (e) {
            reject(e);
          }
        };
        reader.onerror = () =>
          reject(
            new Error(
              t('documents.uploadResult.readFailed', { name: file.name }),
            ),
          );
        reader.readAsDataURL(file);
      });

      try {
        await uploadPromise;
      } catch (err) {
        console.error(`Upload failed for ${file.name}:`, err);
        failures.push({ name: file.name, reason: uploadFailureReason(err) });
      }
      bumpUploadProgress();
    }

    if (successCount > 0) {
      toast.success(
        t('documents.uploadResult.success', { count: successCount }),
      );
    }
    if (failures.length > 0) {
      const { title, description } = formatUploadFailures(failures, t);
      toast.error(title, { description });
    }

    setUploadProgress(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileDelete = async (filename: string) => {
    const confirmed = await confirmAction(t('documents.delete.message'), {
      title: t('documents.delete.title', { name: filename }),
      confirmLabel: t('common:delete'),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await deleteFileMutation.mutateAsync({ id: kbId, filename });
      toast.success(t('documents.delete.success'));
    } catch (e: any) {
      toast.error(t('documents.delete.failed', { message: e.message }));
    }
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);

    const items = Array.from(e.dataTransfer.items);
    if (items.length === 0) return;

    let successCount = 0;
    const failures: UploadFailure[] = [];

    // Recursively discover every dropped file — including files inside dropped
    // folders — up front, so the progress total is the real upload count.
    const collectEntry = async (
      entry: any,
      pathPrefix = '',
    ): Promise<DroppedUpload[]> => {
      if (entry.isFile) {
        try {
          const file = await new Promise<File>((resolve, reject) =>
            entry.file(resolve, reject),
          );
          const relativeName = pathPrefix
            ? `${pathPrefix}/${file.name}`
            : file.name;
          return [{ file, relativeName }];
        } catch (err) {
          console.error(
            `[Knowledge] Error getting file from entry ${entry.name}:`,
            err,
          );
          failures.push({
            name: entry.name,
            reason: uploadFailureReason(err),
          });
          return [];
        }
      }
      if (entry.isDirectory) {
        const reader = entry.createReader();
        const readAllEntries = async () => {
          let allEntries: any[] = [];
          let batch: any[] = [];
          do {
            batch = await new Promise<any[]>((resolve, reject) => {
              reader.readEntries(resolve, reject);
            });
            allEntries = allEntries.concat(batch);
          } while (batch.length > 0);
          return allEntries;
        };

        try {
          const entries = await readAllEntries();
          const collected: DroppedUpload[] = [];
          for (const childEntry of entries) {
            const newPrefix = pathPrefix
              ? `${pathPrefix}/${entry.name}`
              : entry.name;
            collected.push(...(await collectEntry(childEntry, newPrefix)));
          }
          return collected;
        } catch (err) {
          console.error(
            `[Knowledge] Error reading directory ${entry.name}:`,
            err,
          );
          return [];
        }
      }
      return [];
    };

    const collectedLists = await Promise.all(
      items.map((item) => {
        const entry = item.webkitGetAsEntry?.();
        if (entry) return collectEntry(entry, '');
        const file = item.getAsFile?.();
        return Promise.resolve(file ? [{ file, relativeName: file.name }] : []);
      }),
    );
    const droppedUploads = collectedLists.flat();

    if (droppedUploads.length === 0) {
      if (failures.length > 0) {
        const { title, description } = formatUploadFailures(failures, t);
        toast.error(title, { description });
      }
      return;
    }
    setUploadProgress({ done: 0, total: droppedUploads.length });

    for (const { file, relativeName } of droppedUploads) {
      const reader = new FileReader();
      await new Promise<void>((resolve) => {
        reader.onload = async () => {
          const base64 = (reader.result as string).split(',')[1];
          try {
            await uploadMutation.mutateAsync({
              id: kbId,
              name: relativeName,
              content: base64,
            });
            successCount++;
          } catch (e) {
            console.error(`[Knowledge] Failed to upload ${file.name}:`, e);
            failures.push({
              name: relativeName,
              reason: uploadFailureReason(e),
            });
          }
          resolve();
        };
        reader.onerror = () => {
          console.error(`[Knowledge] Failed to read ${file.name}`);
          failures.push({
            name: relativeName,
            reason: t('documents.uploadResult.readFailed', {
              name: file.name,
            }),
          });
          resolve();
        };
        reader.readAsDataURL(file);
      });
      bumpUploadProgress();
    }

    if (successCount > 0)
      toast.success(
        t('documents.uploadResult.dropped', { count: successCount }),
      );
    if (failures.length > 0) {
      const { title, description } = formatUploadFailures(failures, t);
      toast.error(title, { description });
    }
    setUploadProgress(null);
  };

  if (readingDocPath) {
    if (readingFile) {
      return (
        <Suspense
          fallback={
            <div role="status" className="p-4 text-sm text-muted-foreground">
              {t('documents.viewerLoading')}
            </div>
          }
        >
          <KnowledgeDocumentReader
            kbId={kbId}
            file={readingFile}
            onClose={onCloseDocument}
          />
        </Suspense>
      );
    }
    if (filesQuery.isPending) {
      // Deep-linked ?doc= while the file list resolves.
      return (
        <div
          role="status"
          className="flex-1 flex flex-col items-center justify-center gap-2 p-4 text-sm text-muted-foreground"
        >
          <Loader2 className="size-5 animate-spin opacity-50" aria-hidden />
          {t('documents.loading')}
        </div>
      );
    }
    // Loaded but the path is not in the list (or the list errored): fall
    // through to the documents list, which shows the fallback notice.
  }

  return (
    <ScrollArea
      data-ui="knowledge-document-area"
      data-kb-id={kbId}
      className="flex-1 min-w-0 min-h-0 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full"
    >
      <div className="p-4 sm:p-6">
        {docMissing && (
          <p
            role="alert"
            data-ui="knowledge-document-not-found"
            className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-800 dark:text-amber-400"
          >
            <AlertCircle className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              {t('documents.docNotFound', { name: readingDocPath })}
            </span>
          </p>
        )}
        <section>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="text-sm font-semibold flex items-center gap-2 min-w-0">
              <FileText className="size-4 text-muted-foreground shrink-0" />{' '}
              {t('documents.title')}
              <span className="font-normal text-muted-foreground">
                {isSearching
                  ? searchQuery.isSuccess &&
                    t('documents.results', { count: searchQuery.data.length })
                  : !filesUnavailable && (visibleFiles?.length ?? 0)}
                {!isSearching &&
                  !filesUnavailable &&
                  selectedTags.length > 0 &&
                  ` / ${files?.length ?? 0}`}
              </span>
            </h2>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <div
                role="group"
                aria-label={t('documents.view.label')}
                className="flex items-center gap-0.5 rounded-md border border-border p-0.5"
              >
                <Button
                  variant={view === 'grid' ? 'secondary' : 'ghost'}
                  size="icon-xs"
                  aria-pressed={view === 'grid'}
                  aria-label={t('documents.view.grid')}
                  onClick={() => setView('grid')}
                >
                  <LayoutGrid className="size-3.5" />
                </Button>
                <Button
                  variant={view === 'list' ? 'secondary' : 'ghost'}
                  size="icon-xs"
                  aria-pressed={view === 'list'}
                  aria-label={t('documents.view.list')}
                  onClick={() => setView('list')}
                >
                  <List className="size-3.5" />
                </Button>
              </div>
              <Select
                compact
                value={sort}
                onValueChange={(value) => setSort(value as DocumentsSort)}
                aria-label={t('documents.sort.label')}
                className="max-w-full"
              >
                <SelectItem value="name">{t('documents.sort.name')}</SelectItem>
                <SelectItem value="added">
                  {t('documents.sort.added')}
                </SelectItem>
                <SelectItem value="published">
                  {t('documents.sort.published')}
                </SelectItem>
                <SelectItem value="size">{t('documents.sort.size')}</SelectItem>
              </Select>
              <Tooltip content={t('documents.thumbnailHint')} redundant={false}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground"
                  aria-label={t('documents.thumbnailTooltip')}
                >
                  <Info className="size-3.5" />
                </Button>
              </Tooltip>
              {canEditDocuments && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!!uploadProgress || uploadMutation.isPending}
                  aria-label={
                    uploadProgress
                      ? uploadProgress.total > 1
                        ? t('documents.uploadProgress', {
                            done: uploadProgress.done,
                            total: uploadProgress.total,
                          })
                        : t('documents.uploading')
                      : undefined
                  }
                >
                  {uploadProgress ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      {uploadProgress.total > 1
                        ? `${uploadProgress.done}/${uploadProgress.total}`
                        : t('documents.uploading')}
                    </>
                  ) : (
                    <>
                      <Upload className="size-3.5" />
                      {t('documents.upload')}
                    </>
                  )}
                </Button>
              )}
              <input
                type="file"
                ref={fileInputRef}
                className="hidden"
                onChange={handleFileUpload}
                multiple
              />
            </div>
          </div>

          <>
            <FieldRow
              as="form"
              data-ui="knowledge-search"
              className="mb-3 w-full"
              onSubmit={(event) => {
                event.preventDefault();
                setSubmittedSearch(searchInput.trim());
              }}
            >
              <SearchInput
                aria-label={t('documents.search.label')}
                placeholder={t('documents.search.placeholder')}
                value={searchInput}
                onChange={(event) =>
                  handleSearchInputChange(event.target.value)
                }
                wrapperClassName="min-w-0 flex-1"
              />
              <Button
                type="submit"
                variant="secondary"
                disabled={!searchInput.trim()}
              >
                {t('documents.search.submit')}
              </Button>
              {isSearching && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setSearchInput('');
                    setSubmittedSearch('');
                  }}
                >
                  {t('documents.search.clear')}
                </Button>
              )}
            </FieldRow>
            <label
              data-ui="knowledge-search-verifier"
              className="mb-3 flex items-center gap-2 text-xs text-muted-foreground"
            >
              <Checkbox
                checked={verifySearch}
                onCheckedChange={(checked) => setVerifySearch(checked === true)}
              />
              <span>
                {t('documents.verify.label')}{' '}
                <span className="text-muted-foreground/70">
                  {t('documents.verify.slower')}
                </span>
              </span>
            </label>
            <KnowledgeTagFilter
              tags={tagSuggestions}
              selected={selectedTags}
              onChange={setSelectedTags}
            />
            {tagsFailed && (
              <p role="alert" className="text-xs text-destructive mb-2">
                {t('documents.tagsLoadFailed')}
              </p>
            )}
            {isSearching ? (
              <KnowledgeSearchResults
                query={submittedSearch}
                results={searchQuery.data}
                isLoading={searchQuery.isLoading}
                isError={!!searchQuery.error}
                files={files}
                onOpenDocument={onOpenDocument}
              />
            ) : (
              <div
                className={cn(
                  'rounded-xl border-2 border-dashed transition-colors',
                  isDragging
                    ? 'border-primary bg-primary/5'
                    : 'border-transparent',
                )}
                // Viewers get no drop zone: attaching the handlers would
                // highlight the area and accept drops that then 403.
                {...(canEditDocuments
                  ? {
                      onDragEnter: handleDragEnter,
                      onDragOver: handleDragOver,
                      onDragLeave: handleDragLeave,
                      onDrop: handleDrop,
                    }
                  : {})}
              >
                {filesLoad.phase === 'loading' ? (
                  <div className="py-8 text-center text-xs text-muted-foreground flex flex-col items-center gap-2">
                    <Loader2
                      className="size-4 animate-spin opacity-50"
                      aria-hidden
                    />
                    {t('documents.loading')}
                  </div>
                ) : filesUnavailable ? (
                  <div data-ui="knowledge-documents-error">
                    <QueryErrorState
                      title={t('documents.loadError.title')}
                      error={
                        filesLoad.error ??
                        new Error(t('documents.loadError.fallback'))
                      }
                      onRetry={filesLoad.retry}
                      isRetrying={filesLoad.isRetrying}
                    />
                  </div>
                ) : filesLoad.phase === 'empty' ? (
                  <div className="py-12 text-center text-xs text-muted-foreground flex flex-col items-center gap-3">
                    <FileText className="size-8 opacity-20" />
                    <div>
                      <p className="font-medium">
                        {t('documents.empty.title')}
                      </p>
                      <p className="opacity-60">
                        {t('documents.empty.description')}
                      </p>
                    </div>
                    <p className="opacity-60 max-w-xs">
                      {t('documents.thumbnailHint')}
                    </p>
                  </div>
                ) : (
                  <>
                    {filesLoad.staleError && (
                      <div
                        role="alert"
                        className="mb-3 flex items-center justify-between gap-3 text-xs text-destructive"
                      >
                        <span className="min-w-0">
                          {t('documents.refreshFailed', {
                            message: filesLoad.staleError.message,
                          })}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          className="shrink-0"
                          disabled={filesLoad.isRetrying}
                          onClick={filesLoad.retry}
                        >
                          {filesLoad.isRetrying && (
                            <Loader2 className="animate-spin" aria-hidden />
                          )}
                          {t('common:retry')}
                        </Button>
                      </div>
                    )}
                    {filesQuery.isSuccess && !sortedFiles.length && (
                      <p
                        className="py-8 text-center text-sm text-muted-foreground"
                        role="status"
                      >
                        {listFilter
                          ? t('documents.noNameMatch', {
                              query: searchInput.trim(),
                            })
                          : t('documents.noTagMatch')}
                      </p>
                    )}
                    {view === 'grid' ? (
                      <KnowledgeItemGrid data-ui="knowledge-documents">
                        {sortedFiles.map((file) => (
                          <DocumentCard
                            key={file.name}
                            kbId={kbId}
                            file={file}
                            view="grid"
                            canEdit={canEditDocuments}
                            activeTags={selectedTags}
                            onToggleTag={toggleTag}
                            onOpenDocument={onOpenDocument}
                            onEditTags={setEditingTags}
                            onDelete={handleFileDelete}
                          />
                        ))}
                      </KnowledgeItemGrid>
                    ) : (
                      <div
                        data-ui="knowledge-documents"
                        className="flex flex-col gap-2"
                      >
                        {sortedFiles.map((file) => (
                          <DocumentCard
                            key={file.name}
                            kbId={kbId}
                            file={file}
                            view="list"
                            canEdit={canEditDocuments}
                            activeTags={selectedTags}
                            onToggleTag={toggleTag}
                            onOpenDocument={onOpenDocument}
                            onEditTags={setEditingTags}
                            onDelete={handleFileDelete}
                          />
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </>
          <Dialog
            open={!!editingTags}
            onOpenChange={(open) => {
              if (!open) setEditingTags(null);
            }}
          >
            {editingTags && (
              <KnowledgeDocumentTagEditor
                key={editingTags.name}
                kbId={kbId}
                file={editingTags}
                suggestions={tagSuggestions}
                onSaved={() => setEditingTags(null)}
              />
            )}
          </Dialog>
        </section>
      </div>
    </ScrollArea>
  );
}

/** Tag badges on a document card toggle that tag in the active filter. */
function DocumentTagChips({
  file,
  activeTags,
  onToggleTag,
}: {
  file: KnowledgeFile;
  activeTags: string[];
  onToggleTag: (tag: string) => void;
}) {
  const { t } = useTranslation('knowledge');
  return (
    <div data-ui="knowledge-document-tags" className="flex flex-wrap gap-1">
      {file.tags.map((tag) => {
        const active = activeTags.some(
          (selected) => selected.toLowerCase() === tag.toLowerCase(),
        );
        return (
          <Badge
            key={tag.toLowerCase()}
            asChild
            variant={active ? 'default' : 'secondary'}
            className={cn(
              'max-w-full whitespace-normal font-normal text-xs cursor-pointer',
              !active && 'text-muted-foreground',
            )}
          >
            <button
              type="button"
              data-ui="knowledge-document-tag"
              aria-pressed={active}
              aria-label={t('documents.tag.toggle', { tag })}
              onClick={() => onToggleTag(tag)}
            >
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                {tag}
              </span>
            </button>
          </Badge>
        );
      })}
      {!file.tags.length && (
        <span className="text-xs text-muted-foreground">
          {t('documents.noTags')}
        </span>
      )}
    </div>
  );
}

function DocumentMeta({
  file,
  className,
}: {
  file: KnowledgeFile;
  className?: string;
}) {
  const { t } = useTranslation('knowledge');
  return (
    <div
      data-ui="knowledge-document-footer"
      className={cn(
        'flex flex-wrap gap-x-2 gap-y-0.5 justify-between border-t border-border/40 pt-2 mt-auto text-[10px] text-muted-foreground',
        className,
      )}
    >
      <span>{(file.size / 1024).toFixed(1)} KB</span>
      <span
        data-ui="knowledge-document-dates"
        className="flex flex-wrap justify-end gap-x-2"
      >
        {file.publishedAt && (
          <Tooltip content={t('documents.published')}>
            <span>
              {t('documents.publishedOn', {
                date: new Date(file.publishedAt).toLocaleDateString(uiLocale()),
              })}
            </span>
          </Tooltip>
        )}
        <Tooltip content={t('documents.addedTitle')}>
          <span>
            {t('documents.addedOn', {
              date: new Date(file.addedAt).toLocaleDateString(uiLocale()),
            })}
          </span>
        </Tooltip>
      </span>
    </div>
  );
}

/**
 * One document in the KB, in the persisted Grid or List view. Both keep
 * data-ui="knowledge-document" and data-document-path.
 */
function DocumentCard({
  kbId,
  file,
  view,
  canEdit,
  activeTags,
  onToggleTag,
  onOpenDocument,
  onEditTags,
  onDelete,
}: {
  kbId: string;
  file: KnowledgeFile;
  view: DocumentsView;
  /** False for viewers: tag editing and deletion are hidden entirely. */
  canEdit: boolean;
  activeTags: string[];
  onToggleTag: (tag: string) => void;
  onOpenDocument: (path: string) => void;
  onEditTags: (file: KnowledgeFile) => void;
  onDelete: (filename: string) => void;
}) {
  const { t } = useTranslation('knowledge');
  const titleButton = (
    <button
      type="button"
      className="text-left hover:text-primary hover:underline focus-visible:underline outline-none"
      aria-label={t('documents.read', { name: file.name })}
      onClick={() => onOpenDocument(file.name)}
    >
      {file.title || file.name.split('/').pop()}
    </button>
  );
  // Viewers keep the read action; only editors/owners get write actions.
  const actionButtons = canEdit ? (
    <>
      <Tooltip content={t('documents.editTags')}>
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0"
          aria-label={t('documents.editTagsFor', { name: file.name })}
          onClick={() => onEditTags(file)}
        >
          <Tags className="size-3.5" />
        </Button>
      </Tooltip>
      <Button
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-muted-foreground hover:text-destructive"
        aria-label={t('documents.deleteFile', { name: file.name })}
        onClick={() => onDelete(file.name)}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </>
  ) : null;

  if (view === 'list') {
    return (
      <KnowledgeItemCard
        data-ui="knowledge-document"
        data-document-path={file.name}
        className="flex-row items-center gap-2.5 p-2.5 sm:p-3"
      >
        <button
          type="button"
          className="shrink-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t('documents.read', { name: file.name })}
          onClick={() => onOpenDocument(file.name)}
        >
          {file.thumbnail ? (
            <DocumentThumbnail
              key={`${file.name}:${file.thumbnail.mtime}`}
              kbId={kbId}
              file={file}
              compact
            />
          ) : (
            <div className="size-11 sm:size-12 rounded-md bg-primary/10 border border-border/40 flex items-center justify-center">
              <FileText className="size-4 text-primary" />
            </div>
          )}
        </button>
        <div className="min-w-0 flex-1 flex flex-col gap-1">
          <ClippedText
            tag="h3"
            text={file.name}
            className="text-sm font-semibold leading-snug truncate"
          >
            {titleButton}
          </ClippedText>
          <p
            data-ui="knowledge-document-filename"
            className="text-xs text-muted-foreground truncate"
          >
            {file.name.includes('/') && (
              <Folder className="inline size-3 mr-1" aria-hidden />
            )}
            {file.name}
          </p>
          <DocumentTagChips
            file={file}
            activeTags={activeTags}
            onToggleTag={onToggleTag}
          />
          <DocumentMeta
            file={file}
            className="border-t-0 pt-0 mt-0 justify-start"
          />
        </div>
        <div className="flex shrink-0 items-center">{actionButtons}</div>
      </KnowledgeItemCard>
    );
  }

  return (
    <KnowledgeItemCard
      data-ui="knowledge-document"
      data-document-path={file.name}
    >
      {file.thumbnail && (
        <button
          type="button"
          className="w-full text-left focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t('documents.preview', { name: file.name })}
          onClick={() => onOpenDocument(file.name)}
        >
          <DocumentThumbnail
            key={`${file.name}:${file.thumbnail.mtime}`}
            kbId={kbId}
            file={file}
          />
        </button>
      )}
      <div className="p-3 sm:p-4 flex flex-col gap-3 flex-1">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="p-1.5 bg-primary/10 rounded shrink-0">
            <FileText className="size-4 text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <ClippedText
              tag="h3"
              text={file.name}
              className="text-sm font-semibold line-clamp-2 break-words [overflow-wrap:anywhere] leading-snug"
            >
              {titleButton}
            </ClippedText>
            {file.title && (
              <p
                data-ui="knowledge-document-filename"
                className="text-xs text-muted-foreground truncate mt-0.5"
              >
                {file.name.split('/').pop()}
              </p>
            )}
            {file.description && (
              <p
                data-ui="knowledge-document-description"
                className="text-xs text-muted-foreground truncate mt-1"
              >
                {file.description}
              </p>
            )}
            <KnowledgeSourceLink sourceUrl={file.sourceUrl} className="mt-1" />
            {file.name.includes('/') && (
              <ClippedText
                tag="p"
                text={file.name}
                className="text-xs text-muted-foreground truncate mt-1"
              >
                <Folder className="inline size-3 mr-1" />
                {file.name.split('/').slice(0, -1).join('/')}
              </ClippedText>
            )}
          </div>
          {actionButtons}
        </div>
        <DocumentTagChips
          file={file}
          activeTags={activeTags}
          onToggleTag={onToggleTag}
        />
        <DocumentMeta file={file} />
      </div>
    </KnowledgeItemCard>
  );
}

function KnowledgeSearchResults({
  query,
  results,
  isLoading,
  isError,
  files,
  onOpenDocument,
}: {
  query: string;
  results:
    | Array<{
        id: string;
        content: string;
        metadata: { source?: string; tags?: string[] };
        score?: number;
      }>
    | undefined;
  isLoading: boolean;
  isError: boolean;
  files: KnowledgeFile[] | undefined;
  onOpenDocument: (path: string) => void;
}) {
  const { t } = useTranslation('knowledge');
  if (isLoading) {
    return (
      <div
        data-ui="knowledge-search-results"
        className="py-8 text-center text-sm text-muted-foreground"
      >
        <Loader2 className="mx-auto mb-2 size-4 animate-spin" aria-hidden />
        {t('documents.searchResults.searching')}
      </div>
    );
  }
  if (isError) {
    return (
      <p
        data-ui="knowledge-search-results"
        role="alert"
        className="py-8 text-center text-sm text-destructive"
      >
        {t('documents.searchResults.failed')}
      </p>
    );
  }
  if (!results?.length) {
    return (
      <p
        data-ui="knowledge-search-results"
        role="status"
        className="py-8 text-center text-sm text-muted-foreground"
      >
        {t('documents.searchResults.none', { query })}
      </p>
    );
  }
  return (
    <div data-ui="knowledge-search-results" className="space-y-3">
      {results.map((result) => (
        <article
          key={result.id}
          data-ui="knowledge-search-result"
          data-source={result.metadata.source || undefined}
          className="rounded-xl border border-border bg-card p-4 shadow-sm"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            {(() => {
              // A source that matches a loaded file opens it in the reader;
              // anything else stays plain text.
              const source = result.metadata.source;
              const matched = source
                ? files?.find((file) => file.name === source)
                : undefined;
              if (!matched || !source) {
                return (
                  <span className="font-medium text-foreground">
                    {source || t('documents.searchResults.unknownSource')}
                  </span>
                );
              }
              return (
                <button
                  type="button"
                  data-ui="knowledge-search-result-source"
                  className="font-medium text-foreground text-left break-all hover:text-primary hover:underline focus-visible:underline outline-none"
                  aria-label={t('documents.searchResults.openSource', {
                    name: source,
                  })}
                  onClick={() => onOpenDocument(matched.name)}
                >
                  {source}
                </button>
              );
            })()}
            {typeof result.score === 'number' && (
              <span>
                {t('documents.searchResults.score', {
                  score: (result.score * 100).toFixed(0),
                })}
              </span>
            )}
          </div>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
            {result.content}
          </p>
          {!!result.metadata.tags?.length && (
            <div className="mt-3 flex flex-wrap gap-1">
              {result.metadata.tags.map((tag) => (
                <Badge
                  key={tag}
                  variant="secondary"
                  className="font-normal text-xs"
                >
                  {tag}
                </Badge>
              ))}
            </div>
          )}
        </article>
      ))}
    </div>
  );
}

function DocumentThumbnail({
  kbId,
  file,
  compact = false,
}: {
  kbId: string;
  file: KnowledgeFile;
  /** Small fixed tile for list rows instead of the full-width 16:9 card image. */
  compact?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [src, setSrc] = useState<string>();
  const containerRef = useRef<HTMLDivElement>(null);
  const url = knowledgeThumbnailUrl(kbId, file);
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    // Module routes require device signatures even for browser image requests.
    const load = async () => {
      try {
        const response = await apiFetch(url);
        if (!response.ok) throw new Error('Thumbnail unavailable');
        const native = getNativeBinaryDataUrl(response);
        const blob = native ? null : await response.blob();
        if (cancelled) return;
        objectUrl = blob ? URL.createObjectURL(blob) : undefined;
        setSrc(native?.url ?? objectUrl);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void load();
        }
      },
      { rootMargin: '256px' },
    );
    if (containerRef.current) observer.observe(containerRef.current);
    return () => {
      cancelled = true;
      observer.disconnect();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);
  if (failed) return null;
  return (
    <div
      ref={containerRef}
      data-ui="knowledge-document-thumbnail"
      className={cn(
        'overflow-hidden bg-muted/30',
        compact
          ? 'size-11 sm:size-12 shrink-0 rounded-md border border-border/40'
          : 'aspect-video border-b border-border/40',
      )}
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        className="size-full object-cover"
        onError={() => setFailed(true)}
      />
    </div>
  );
}
