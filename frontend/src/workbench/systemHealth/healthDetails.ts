export const healthNumber = (value: unknown): number | null => {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
};

export const healthText = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value : null;
