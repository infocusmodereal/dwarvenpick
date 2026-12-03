import { sortDownIcon, sortUpIcon } from '../icons';
import type { SortOrder } from '../useHistoryAuditFilters';
import { formatExecutionTimestamp, toStatusToneClass } from '../utils';
import HistoryDisclosure from './HistoryDisclosure';
import SearchablePicker from './SearchablePicker';
import { IconGlyph } from './WorkbenchIcons';

const timestampFormat = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
});

const pageSizeOptions = ['10', '100', '250', '500', '1000'].map((size) => ({
    value: size,
    label: size
}));

export function HistoryTimestamp({ value }: { value: string }) {
    const date = new Date(value);
    return (
        <time dateTime={value} title={formatExecutionTimestamp(value)}>
            {Number.isNaN(date.getTime()) ? value : timestampFormat.format(date)}
        </time>
    );
}

export function HistoryStatus({ status }: { status: string }) {
    return (
        <span className={`${toStatusToneClass(status)} history-status`}>
            {status.toLowerCase()}
        </span>
    );
}

export function HistoryDateFilter({
    from,
    to,
    onFromChange,
    onToChange
}: {
    from: string;
    to: string;
    onFromChange: (value: string) => void;
    onToChange: (value: string) => void;
}) {
    return (
        <HistoryDisclosure
            label="Date range"
            trigger={
                <>
                    {from || to ? 'Date range set' : 'All dates'} <IconGlyph icon="chevron-down" />
                </>
            }
        >
            <label>
                From{' '}
                <input
                    type="datetime-local"
                    value={from}
                    onChange={(event) => onFromChange(event.target.value)}
                />
            </label>
            <label>
                To{' '}
                <input
                    type="datetime-local"
                    value={to}
                    onChange={(event) => onToChange(event.target.value)}
                />
            </label>
        </HistoryDisclosure>
    );
}

export function HistorySortHeader({
    label,
    sortOrder,
    onToggleSortOrder
}: {
    label: string;
    sortOrder: SortOrder;
    onToggleSortOrder: () => void;
}) {
    const newestFirst = sortOrder === 'newest';
    return (
        <th
            scope="col"
            className="history-submitted-column"
            aria-sort={newestFirst ? 'descending' : 'ascending'}
        >
            <button
                type="button"
                className="history-sort"
                onClick={onToggleSortOrder}
                title={newestFirst ? 'Show oldest first' : 'Show newest first'}
            >
                {label}
                <span
                    aria-hidden
                    dangerouslySetInnerHTML={{ __html: newestFirst ? sortDownIcon : sortUpIcon }}
                />
            </button>
        </th>
    );
}

export function HistoryPageSize({
    value,
    onChange
}: {
    value: number;
    onChange: (value: number) => void;
}) {
    return (
        <div className="result-page-size-inline">
            <span className="history-page-size-label" aria-hidden>
                Show rows
            </span>
            <SearchablePicker
                noun="page size"
                triggerLabel="Show rows"
                placement="top"
                value={String(value)}
                onChange={(size) => onChange(Number(size))}
                searchable={false}
                items={pageSizeOptions}
            />
        </div>
    );
}
