import { csvExportFileName } from './queryResults';

const formatCsvCell = (value: string | null | undefined, spreadsheet: boolean): string => {
    if (value === null || value === undefined) {
        return '';
    }

    const text = String(value);
    const spreadsheetValue =
        spreadsheet &&
        /^[=+@-]$/.test(
            text
                .replace(/^[\s\p{Cc}\p{Cf}]+/u, '')
                .slice(0, 1)
                .normalize('NFKC')
        );
    const raw = spreadsheetValue ? `\t${text}` : text;
    const requiresQuotes =
        (spreadsheet && /[;\t]/.test(raw)) ||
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

const downloadCsvBlob = (fileName: string, blob: Blob) => {
    const objectUrl = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.URL.revokeObjectURL(objectUrl);
};

export const downloadCsv = (fileName: string, csv: string) =>
    downloadCsvBlob(fileName, new Blob([csv], { type: 'text/csv;charset=utf-8' }));

type ServerCsvRequest = {
    url: string;
    fallbackName: string;
    spreadsheet: boolean;
    readFriendlyError: (response: Response) => Promise<string>;
};

export const downloadServerCsv = async ({
    url,
    fallbackName,
    spreadsheet,
    readFriendlyError
}: ServerCsvRequest): Promise<string> => {
    const response = await fetch(url, { method: 'GET', credentials: 'include' });
    if (!response.ok) throw new Error(await readFriendlyError(response));

    const mode = response.headers.get('X-Dwarvenpick-Csv-Mode') ?? 'raw';
    if (mode !== (spreadsheet ? 'spreadsheet' : 'raw')) {
        void response.body?.cancel().catch(() => undefined);
        throw new Error('The server did not return the requested CSV format. Try again later.');
    }

    const fileName = csvExportFileName(response.headers.get('Content-Disposition'), fallbackName);
    downloadCsvBlob(fileName, await response.blob());
    return fileName;
};
