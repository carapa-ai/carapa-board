import { createFileRoute } from '@tanstack/react-router';
import { KnowledgeHub } from '@/components/knowledge/knowledge-hub';

export interface KnowledgeSearch {
  kb?: string;
  doc?: string;
}

function parseOptionalParam(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export const Route = createFileRoute('/knowledge')({
  validateSearch: (search: Record<string, unknown>): KnowledgeSearch => {
    const kb = parseOptionalParam(search.kb);
    // A document only makes sense inside a knowledge base.
    const doc = kb ? parseOptionalParam(search.doc) : undefined;
    return { kb, doc };
  },
  component: KnowledgeHub,
});
