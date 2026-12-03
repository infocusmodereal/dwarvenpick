import { useEffect, useRef, type ReactNode } from 'react';
import { IconButton } from './WorkbenchIcons';

export default function HistoryDetailsPanel({
    id,
    title,
    onClose,
    children
}: {
    id: string;
    title: string;
    onClose: () => void;
    children: ReactNode;
}) {
    const panel = useRef<HTMLElement>(null);

    useEffect(() => {
        panel.current?.focus({ preventScroll: true });
    }, []);

    return (
        <aside
            id={id}
            ref={panel}
            tabIndex={-1}
            className="history-details"
            aria-labelledby={`${id}-heading`}
            onKeyDown={(event) => {
                if (event.key === 'Escape') onClose();
            }}
        >
            <header className="history-detail-heading">
                <h3 id={`${id}-heading`}>{title}</h3>
                <IconButton icon="close" title="Close details" onClick={onClose} />
            </header>
            {children}
        </aside>
    );
}
