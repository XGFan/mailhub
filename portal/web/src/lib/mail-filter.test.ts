import { describe, expect, it } from 'vitest';
import { getMailFilterSummary } from './mail-filter';

describe('getMailFilterSummary', () => {
  it('returns default label and zero count when no filters are active', () => {
    expect(
      getMailFilterSummary({
        field: 'all',
        favoriteOnly: false,
        includeSpam: false,
      }),
    ).toEqual({
      activeFilterCount: 0,
      filterLabel: 'Filter',
    });
  });

  it('formats a single active search field filter', () => {
    expect(
      getMailFilterSummary({
        field: 'to',
        favoriteOnly: false,
        includeSpam: false,
      }),
    ).toEqual({
      activeFilterCount: 1,
      filterLabel: 'Filter (1 active: Search in To)',
    });

    expect(
      getMailFilterSummary({
        field: 'from',
        favoriteOnly: false,
        includeSpam: false,
      }),
    ).toEqual({
      activeFilterCount: 1,
      filterLabel: 'Filter (1 active: Search in From)',
    });

    expect(
      getMailFilterSummary({
        field: 'subject',
        favoriteOnly: false,
        includeSpam: false,
      }),
    ).toEqual({
      activeFilterCount: 1,
      filterLabel: 'Filter (1 active: Search in Subject)',
    });
  });

  it('formats a single active view filter', () => {
    expect(
      getMailFilterSummary({
        field: 'all',
        favoriteOnly: true,
        includeSpam: false,
      }),
    ).toEqual({
      activeFilterCount: 1,
      filterLabel: 'Filter (1 active: Starred)',
    });

    expect(
      getMailFilterSummary({
        field: 'all',
        favoriteOnly: false,
        includeSpam: true,
      }),
    ).toEqual({
      activeFilterCount: 1,
      filterLabel: 'Filter (1 active: Show spam)',
    });
  });

  it('formats two active filters in menu order', () => {
    expect(
      getMailFilterSummary({
        field: 'all',
        favoriteOnly: true,
        includeSpam: true,
      }),
    ).toEqual({
      activeFilterCount: 2,
      filterLabel: 'Filter (2 active: Starred, Show spam)',
    });

    expect(
      getMailFilterSummary({
        field: 'from',
        favoriteOnly: true,
        includeSpam: false,
      }),
    ).toEqual({
      activeFilterCount: 2,
      filterLabel: 'Filter (2 active: Search in From, Starred)',
    });

    expect(
      getMailFilterSummary({
        field: 'to',
        favoriteOnly: false,
        includeSpam: true,
      }),
    ).toEqual({
      activeFilterCount: 2,
      filterLabel: 'Filter (2 active: Search in To, Show spam)',
    });
  });

  it('formats all three active filters', () => {
    expect(
      getMailFilterSummary({
        field: 'subject',
        favoriteOnly: true,
        includeSpam: true,
      }),
    ).toEqual({
      activeFilterCount: 3,
      filterLabel: 'Filter (3 active: Search in Subject, Starred, Show spam)',
    });
  });
});
