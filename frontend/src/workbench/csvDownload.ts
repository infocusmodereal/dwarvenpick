const formatCsvCell = (value: string | null | undefined, spreadsheet: boolean): string => {
    if (value === null || value === undefined) {
        return '';
    }

    const spreadsheetValue =
        spreadsheet &&
        /^[=+@-]$/.test(
            value
                .replace(/^[\s\p{Cc}\p{Cf}]+/u, '')
                .slice(0, 1)
                .normalize('NFKC')
        );
    const raw = spreadsheetValue ? `\t${value}` : value;
    const requiresQuotes =
        spreadsheetValue ||
        raw.includes(',') ||
        raw.includes('"') ||
        raw.includes('\n') ||
        raw.includes('\r');

    if (!requiresQuotes) {
        return raw;
    }

    return `"${raw.replace(/"/g, '""')}"`;
};

export const toCsv = (
    headers: string[],
    rows: Array<Array<string | null | undefined>>,
    spreadsheet = false
): string => {
    const headerRow = headers.map((value) => formatCsvCell(value, spreadsheet)).join(',') + '\n';
    const bodyRows = rows.map(
        (row) => row.map((value) => formatCsvCell(value, spreadsheet)).join(',') + '\n'
    );
    return headerRow + bodyRows.join('');
};

export const downloadCsv = (fileName: string, csv: string) => {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const objectUrl = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.URL.revokeObjectURL(objectUrl);
};
