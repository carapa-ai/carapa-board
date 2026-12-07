import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tags, X } from 'lucide-react';
import { toast } from 'sonner';
import type { KnowledgeFile, KnowledgeTag } from '@/lib/api';
import { useUpdateKnowledgeFileTags } from '@/hooks/use-knowledge';
import { Button } from '@/components/ui/button';
import { FieldRow } from '@/components/ui/field-row';
import { Input } from '@/components/ui/input';
import { SearchInput } from '@/components/ui/search-input';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const tagKey = (tag: string) => tag.trim().toLowerCase();

export function KnowledgeTagFilter({
  tags,
  selected,
  onChange,
}: {
  tags: KnowledgeTag[];
  selected: string[];
  onChange: (tags: string[]) => void;
}) {
  const { t } = useTranslation('knowledge');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  // Reset on the close edge (not only in a close handler) so every way of
  // closing the popover clears the local tag search.
  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);
  return (
    <div
      data-ui="knowledge-tag-filter"
      className="mb-3 flex flex-wrap items-center gap-2 min-w-0"
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button size="xs" variant="outline" className="gap-1.5">
            <Tags className="size-3" /> {t('tags.filter.button')}
            {selected.length > 0 && ` (${selected.length})`}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-72 max-w-[calc(100vw-2rem)]"
          data-ui="knowledge-tag-options"
        >
          <div className="space-y-3">
            <div className="space-y-1">
              <p className="text-sm font-medium leading-none">
                {t('tags.filter.button')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('tags.filter.description')}
              </p>
            </div>
            <SearchInput
              compact
              aria-label={t('tags.filter.findLabel')}
              placeholder={t('tags.filter.findPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="max-h-52 overflow-y-auto space-y-2">
              {tags
                .filter((tag) => tagKey(tag.name).includes(tagKey(search)))
                .map((tag) => (
                  <label
                    key={tagKey(tag.name)}
                    className="flex items-start gap-2 text-sm cursor-pointer"
                  >
                    <Checkbox
                      className="mt-0.5"
                      checked={selected.some(
                        (name) => tagKey(name) === tagKey(tag.name),
                      )}
                      onCheckedChange={(checked) =>
                        onChange(
                          checked
                            ? [...selected, tag.name]
                            : selected.filter(
                                (name) => tagKey(name) !== tagKey(tag.name),
                              ),
                        )
                      }
                    />
                    <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                      {tag.name}
                    </span>
                    <span className="text-xs text-muted-foreground shrink-0">
                      {tag.count}
                    </span>
                  </label>
                ))}
              {!tags.length && (
                <p className="text-xs text-muted-foreground">
                  {t('tags.filter.empty')}
                </p>
              )}
            </div>
          </div>
        </PopoverContent>
      </Popover>
      {selected.map((tag) => (
        <Badge
          key={tagKey(tag)}
          variant="secondary"
          className="max-w-full whitespace-normal gap-1 font-normal"
        >
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            {tag}
          </span>
          <button
            type="button"
            aria-label={t('tags.filter.remove', { tag })}
            className="shrink-0"
            onClick={() =>
              onChange(selected.filter((name) => tagKey(name) !== tagKey(tag)))
            }
          >
            <X className="size-3" />
          </button>
        </Badge>
      ))}
      {selected.length > 0 && (
        <Button size="xs" variant="ghost" onClick={() => onChange([])}>
          {t('tags.filter.clear')}
        </Button>
      )}
    </div>
  );
}

export function KnowledgeDocumentTagEditor({
  kbId,
  file,
  suggestions,
  onSaved,
}: {
  kbId: string;
  file: KnowledgeFile;
  suggestions: KnowledgeTag[];
  onSaved: () => void;
}) {
  const { t } = useTranslation('knowledge');
  const [tags, setTags] = useState(file.tags);
  const [input, setInput] = useState('');
  const suggestionId = useId();
  const mutation = useUpdateKnowledgeFileTags();
  const withInput = () => {
    const value = input.trim();
    if (!value || tags.some((tag) => tagKey(tag) === tagKey(value)))
      return tags;
    const existing = suggestions.find(
      (tag) => tagKey(tag.name) === tagKey(value),
    );
    return [...tags, existing?.name || value];
  };
  const save = async () => {
    try {
      await mutation.mutateAsync({
        id: kbId,
        filename: file.name,
        tags: withInput(),
      });
      toast.success(t('tags.editor.updated'));
      onSaved();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : t('tags.editor.failed'),
      );
    }
  };
  return (
    <DialogContent
      data-ui="knowledge-document-tag-editor"
      data-document-path={file.name}
      className="sm:max-w-md"
    >
      <DialogHeader>
        <DialogTitle>{t('tags.editor.title')}</DialogTitle>
        <DialogDescription className="break-words [overflow-wrap:anywhere]">
          {file.name}
        </DialogDescription>
      </DialogHeader>
      <fieldset disabled={mutation.isPending} className="min-w-0 space-y-3">
        <div className="flex flex-wrap gap-2">
          {tags.map((tag) => (
            <Badge
              key={tagKey(tag)}
              variant="secondary"
              className="max-w-full whitespace-normal gap-1 font-normal"
            >
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                {tag}
              </span>
              <button
                type="button"
                aria-label={t('tags.editor.remove', { tag })}
                className="shrink-0"
                onClick={() =>
                  setTags(tags.filter((name) => tagKey(name) !== tagKey(tag)))
                }
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
          {!tags.length && (
            <p className="text-sm text-muted-foreground">
              {t('tags.editor.none')}
            </p>
          )}
        </div>
        <FieldRow>
          <Input
            aria-label={t('tags.editor.addLabel')}
            list={suggestionId}
            placeholder={t('tags.editor.placeholder')}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            className="min-w-0 flex-1"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                setTags(withInput());
                setInput('');
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={!input.trim()}
            onClick={() => {
              setTags(withInput());
              setInput('');
            }}
          >
            {t('tags.editor.add')}
          </Button>
          <datalist id={suggestionId}>
            {suggestions.map((tag) => (
              <option key={tagKey(tag.name)} value={tag.name} />
            ))}
          </datalist>
        </FieldRow>
      </fieldset>
      <DialogFooter>
        <Button
          variant="outline"
          disabled={mutation.isPending}
          onClick={onSaved}
        >
          {t('common:cancel')}
        </Button>
        <Button disabled={mutation.isPending} onClick={save}>
          {mutation.isPending ? t('saving') : t('tags.editor.save')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
