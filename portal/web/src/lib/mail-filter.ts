import type { SearchField } from '@mailhub/shared';

export interface MailFilterState {
  field: SearchField;
  favoriteOnly: boolean;
  includeSpam: boolean;
}

export interface MailFilterSummary {
  activeFilterCount: number;
  filterLabel: string;
}

const SEARCH_FIELD_LABELS: Record<Exclude<SearchField, 'all'>, string> = {
  to: 'To',
  from: 'From',
  subject: 'Subject',
};

/** Summarize active mail list filters for the toolbar button badge and accessible label. */
export function getMailFilterSummary({
  field,
  favoriteOnly,
  includeSpam,
}: MailFilterState): MailFilterSummary {
  const activeLabels: string[] = [];

  if (field !== 'all') {
    activeLabels.push(`Search in ${SEARCH_FIELD_LABELS[field]}`);
  }
  if (favoriteOnly) {
    activeLabels.push('Starred');
  }
  if (includeSpam) {
    activeLabels.push('Show spam');
  }

  const activeFilterCount = activeLabels.length;
  const filterLabel =
    activeFilterCount === 0
      ? 'Filter'
      : `Filter (${activeFilterCount} active: ${activeLabels.join(', ')})`;

  return { activeFilterCount, filterLabel };
}
