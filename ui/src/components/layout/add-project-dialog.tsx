import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectItem } from '@/components/ui/select';
import { useStore } from '@/store';
import { useCreateProject, useProjects } from '@/hooks/use-projects';
import { useNavigate } from '@tanstack/react-router';

/** The same folder-slug normalization POST /api/projects applies to the name. */
function deriveFolderSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

const SLUG_PATTERN = /^[a-z0-9-]+$/;

export function AddProjectDialog() {
  const { t } = useTranslation('misc');
  const open = useStore((s) => s.addProjectDialogOpen);
  const setOpen = useStore((s) => s.setAddProjectDialogOpen);
  const { data: projects } = useProjects();
  const createMutation = useCreateProject();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  // Set once the user edits the folder slug by hand; clearing the field
  // resumes auto-deriving it from the name.
  const [folderEdited, setFolderEdited] = useState(false);
  // Clearing the folder slug immediately restores the name-derived preview.
  const handleFolderChange = (value: string) => {
    if (value === '') {
      setFolderEdited(false);
      setFolder(deriveFolderSlug(name));
    } else {
      setFolder(value);
      setFolderEdited(true);
    }
  };
  const [codeEnabled, setCodeEnabled] = useState(true);
  const [parentId, setParentId] = useState('');
  // Synchronous guard: `isPending` only updates after React re-renders, so a
  // fast second Enter would otherwise send a duplicate request.
  const submittingRef = useRef(false);

  // Per-open dialog state: reset on the `open` edge, not only in the submit
  // handler (cancel, Escape and parent closes bypass that handler).
  useEffect(() => {
    setName('');
    setFolder('');
    setFolderEdited(false);
    setCodeEnabled(true);
    setParentId('');
  }, [open]);

  const parentProjects = (projects ?? []).filter((p) => p.settings?.isParent);

  // The slug the server would use: a non-empty folder field wins, otherwise
  // the name-derived slug.
  const effectiveSlug = folder !== '' ? folder : deriveFolderSlug(name);
  // Reject characters outside [a-z0-9-] and slugs the server's normalization
  // would collapse to empty (e.g. "---" becomes "" after the hyphen strip).
  const slugCharsInvalid =
    effectiveSlug !== '' && !SLUG_PATTERN.test(effectiveSlug);
  const slugInvalid =
    slugCharsInvalid || deriveFolderSlug(effectiveSlug) === '';
  // A pristine dialog shows no error; Create is already disabled while the
  // name is empty.
  const showSlugError = slugInvalid && (name !== '' || folder !== '');

  const handleCreate = async () => {
    if (!name.trim() || slugInvalid || submittingRef.current) return;
    submittingRef.current = true;
    try {
      const project = await createMutation.mutateAsync({
        name: name.trim(),
        folder: folder.trim() || undefined,
        parentId: parentId || undefined,
        codeEnabled,
      });
      setOpen(false);
      if (project?.id) {
        navigate({ to: '/chat/$projectId', params: { projectId: project.id } });
      }
    } catch {
      // The mutation hook reports the failure; keep the dialog open to retry.
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('addProject.title')}</DialogTitle>
          <DialogDescription>{t('addProject.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="proj-name">
              {t('addProject.name')}
            </label>
            <Input
              id="proj-name"
              placeholder={t('addProject.namePlaceholder')}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!folderEdited) setFolder(deriveFolderSlug(e.target.value));
              }}
              onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
              autoFocus
            />
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="proj-folder">
              {t('addProject.folder')}
            </label>
            <Input
              id="proj-folder"
              placeholder={t('addProject.folderPlaceholder')}
              value={folder}
              onChange={(e) => handleFolderChange(e.target.value)}
              aria-invalid={showSlugError || undefined}
              aria-describedby={showSlugError ? 'proj-folder-error' : undefined}
            />
            {showSlugError && (
              <p
                id="proj-folder-error"
                role="alert"
                className="text-xs text-destructive"
              >
                {slugCharsInvalid
                  ? t('addProject.folderInvalid')
                  : t('addProject.folderEmpty')}
              </p>
            )}
          </div>

          <div className="flex items-start space-x-2">
            <Checkbox
              id="proj-code-enabled"
              checked={codeEnabled}
              onCheckedChange={(checked) => setCodeEnabled(checked === true)}
            />
            <div>
              <label
                htmlFor="proj-code-enabled"
                className="text-sm font-medium leading-none"
              >
                {t('addProject.codeProject')}
              </label>
              <p className="text-xs text-muted-foreground mt-1">
                {t('addProject.codeProjectHint')}
              </p>
            </div>
          </div>

          {parentProjects.length > 0 && (
            <div className="space-y-2">
              <label className="text-sm font-medium" htmlFor="proj-parent">
                {t('addProject.parent')}
              </label>
              <Select
                id="proj-parent"
                value={parentId}
                onValueChange={setParentId}
                className="w-full"
              >
                <SelectItem value="">{t('addProject.parentNone')}</SelectItem>
                {parentProjects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name || p.id}
                  </SelectItem>
                ))}
              </Select>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setOpen(false)}>
            {t('common:cancel')}
          </Button>
          <Button
            onClick={handleCreate}
            disabled={!name.trim() || slugInvalid || createMutation.isPending}
          >
            {t('addProject.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
