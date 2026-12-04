import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AuditEventsSection from '../workbench/sections/AuditEventsSection';
import type { AuditEventResponse } from '../workbench/types';

const event = (index: number): AuditEventResponse => ({
    type: `query.event.${index}`,
    actor: `analyst-${index}`,
    outcome: 'succeeded',
    details: { executionId: `exec-${index}` },
    timestamp: `2026-07-22T00:${String(index).padStart(2, '0')}:00Z`
});

const renderSection = (overrides: Partial<ComponentProps<typeof AuditEventsSection>> = {}) =>
    render(
        <AuditEventsSection
            hidden={false}
            auditActionOptions={['query.execute']}
            auditTypeFilter=""
            onAuditTypeFilterChange={vi.fn()}
            auditActorFilter=""
            onAuditActorFilterChange={vi.fn()}
            auditOutcomeOptions={['succeeded']}
            auditOutcomeFilter=""
            onAuditOutcomeFilterChange={vi.fn()}
            auditFromFilter=""
            onAuditFromFilterChange={vi.fn()}
            auditToFilter=""
            onAuditToFilterChange={vi.fn()}
            loadingAuditEvents={false}
            errorMessage=""
            onRefresh={vi.fn()}
            auditSortOrder="newest"
            onToggleSortOrder={vi.fn()}
            onClearFilters={vi.fn()}
            events={[event(1)]}
            {...overrides}
        />
    );

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('AuditEventsSection', () => {
    it('selects actors from outside the loaded events and paginates the table', async () => {
        const fetchActors = vi
            .fn()
            .mockResolvedValue(new Response(JSON.stringify(['ops-archived'])));
        vi.stubGlobal('fetch', fetchActors);
        const onAuditActorFilterChange = vi.fn();
        const onAuditTypeFilterChange = vi.fn();
        const onToggleSortOrder = vi.fn();
        renderSection({
            events: Array.from({ length: 11 }, (_, index) => event(index + 1)),
            onAuditActorFilterChange,
            onAuditTypeFilterChange,
            onToggleSortOrder
        });

        expect(fetchActors).not.toHaveBeenCalled();
        const actorPicker = screen.getByRole('button', { name: 'Filter by actor' });
        expect(actorPicker).toHaveTextContent('All actors');
        fireEvent.click(actorPicker);
        fireEvent.click(await screen.findByRole('option', { name: 'ops-archived' }));
        expect(fetchActors).toHaveBeenCalledWith(
            '/api/admin/audit-events/actors',
            expect.any(Object)
        );
        expect(onAuditActorFilterChange).toHaveBeenCalledWith('ops-archived');
        fireEvent.click(screen.getByRole('button', { name: 'Action' }));
        fireEvent.click(screen.getByRole('option', { name: 'query.execute' }));
        expect(onAuditTypeFilterChange).toHaveBeenCalledWith('query.execute');
        const timestamp = screen.getByRole('columnheader', { name: 'Timestamp' });
        expect(timestamp).toHaveAttribute('aria-sort', 'descending');
        fireEvent.click(within(timestamp).getByRole('button', { name: 'Timestamp' }));
        expect(onToggleSortOrder).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole('button', { name: 'Show rows' }));
        fireEvent.click(screen.getByRole('option', { name: /^10$/ }));
        expect(screen.getByText('analyst-1')).toBeInTheDocument();
        expect(screen.queryByText('analyst-11')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Next Page' }));

        expect(screen.getByText('analyst-11')).toBeInTheDocument();
        expect(screen.getByLabelText('Page 2 of 2')).toBeInTheDocument();
    });

    it('searches only loaded events and exposes structured details on demand', () => {
        renderSection({ events: [event(1), event(2)] });
        expect(screen.queryByText('exec-2')).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Search loaded events'), {
            target: { value: 'YST-2' }
        });
        expect(screen.getByText('analyst-2')).toBeInTheDocument();
        expect(screen.queryByText('analyst-1')).not.toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Search loaded events'), {
            target: { value: 'exec-2' }
        });
        expect(screen.queryByText('analyst-1')).not.toBeInTheDocument();
        expect(screen.getByText('1 of 2 loaded events')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Show rows' })).toBeNull();
        const trigger = screen.getByRole('button', { name: 'Inspect event: query.event.2' });
        fireEvent.click(trigger.closest('tr')!);
        const details = screen.getByRole('complementary', { name: 'Event details' });
        expect(details).toHaveFocus();
        expect(within(details).getByText('exec-2')).toBeInTheDocument();
        expect(within(details).getByText('executionId')).toBeInTheDocument();
        fireEvent.keyDown(details, { key: 'Escape' });
        expect(trigger).toHaveFocus();
        expect(screen.queryByText('exec-2')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
        expect(screen.getByText('analyst-1')).toBeInTheDocument();
    });

    it('renders distinct loading, empty, and error states', () => {
        const { rerender } = renderSection({ events: [], loadingAuditEvents: true });
        expect(screen.getByText('Loading audit events...')).toBeInTheDocument();

        rerender(
            <AuditEventsSection
                hidden={false}
                auditActionOptions={[]}
                auditTypeFilter=""
                onAuditTypeFilterChange={vi.fn()}
                auditActorFilter=""
                onAuditActorFilterChange={vi.fn()}
                auditOutcomeOptions={[]}
                auditOutcomeFilter=""
                onAuditOutcomeFilterChange={vi.fn()}
                auditFromFilter=""
                onAuditFromFilterChange={vi.fn()}
                auditToFilter=""
                onAuditToFilterChange={vi.fn()}
                loadingAuditEvents={false}
                errorMessage="Audit is temporarily unavailable."
                onRefresh={vi.fn()}
                auditSortOrder="newest"
                onToggleSortOrder={vi.fn()}
                onClearFilters={vi.fn()}
                events={[]}
            />
        );

        expect(screen.getByRole('alert')).toHaveTextContent('Audit is temporarily unavailable.');
        expect(screen.getByText('No audit events found for current filters.')).toBeInTheDocument();
    });
});
