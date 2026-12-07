import { ArrowLeft, Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  ActiveTabContent,
  AuthenticatedDownloadLink,
} from '@/components/chat/preview-pane';
import { KnowledgeSourceLink } from './knowledge-source-link';
import { knowledgeFileContentUrl, type KnowledgeFile } from '@/lib/api';

export default function KnowledgeDocumentReader({
  kbId,
  file,
  onClose,
}: {
  kbId: string;
  file: KnowledgeFile;
  onClose: () => void;
}) {
  const { t } = useTranslation('misc');
  const url = knowledgeFileContentUrl(kbId, file.name);
  const title = file.name.split('/').pop() || file.name;
  return (
    <section
      data-ui="knowledge-document-reader"
      data-kb-id={kbId}
      data-document-path={file.name}
      aria-label={t('knowledgeReader.reading', { name: file.name })}
      className="flex flex-1 min-w-0 min-h-0 flex-col overflow-hidden"
    >
      {/* Compact action bar; the document title lives in the PageHeader
          breadcrumb above, so this bar only carries Back, source, Download.
          It wraps (like FilePreviewHeader) and the source link shrinks, so
          every action stays inside the overflow-hidden reader at 360px even
          with long (e.g. German) button labels. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-1.5">
        <Button
          variant="ghost"
          size="sm"
          onClick={onClose}
          autoFocus
          className="shrink-0"
        >
          <ArrowLeft className="size-4" /> {t('knowledgeReader.back')}
        </Button>
        <KnowledgeSourceLink sourceUrl={file.sourceUrl} className="min-w-0" />
        <Button
          variant="outline"
          size="sm"
          asChild
          className="ml-auto shrink-0"
        >
          <AuthenticatedDownloadLink url={url} href={url} title={title}>
            <Download className="size-4" /> {t('knowledgeReader.download')}
          </AuthenticatedDownloadLink>
        </Button>
      </div>
      <div
        className="min-h-0 flex-1 overflow-hidden"
        data-ui="knowledge-document-preview"
      >
        <ActiveTabContent
          key={file.name}
          tab={{
            id: file.name,
            title,
            kind: 'file',
            source: url,
            path: file.name,
            size: file.size,
          }}
          fetchUrl={url}
          project_id=""
          conversation_id={null}
        />
      </div>
    </section>
  );
}
