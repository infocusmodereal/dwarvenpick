import { useEffect, useRef, useState } from 'react';
import SearchablePicker from './SearchablePicker';

const sources = {
    history: { noun: 'user', label: 'Filter by username', endpoint: '/api/queries/history/actors' },
    audit: { noun: 'actor', label: 'Filter by actor', endpoint: '/api/admin/audit-events/actors' }
} as const;

type Props = {
    source?: keyof typeof sources;
    value: string;
    onChange: (value: string) => void;
};

export default function HistoryActorPicker({ source = 'history', value, onChange }: Props) {
    const { noun, label, endpoint } = sources[source];
    const [actors, setActors] = useState<string[]>([]);
    const [statusMessage, setStatusMessage] = useState('');
    const activeRequest = useRef<AbortController | null>(null);

    useEffect(() => () => activeRequest.current?.abort(), []);

    const loadActors = async () => {
        if (activeRequest.current) return;

        const controller = new AbortController();
        activeRequest.current = controller;
        setStatusMessage(`Loading ${noun}s…`);
        try {
            const response = await fetch(endpoint, {
                credentials: 'include',
                signal: controller.signal
            });
            if (!response.ok) throw new Error(`Failed to load ${noun}s`);
            const names = (await response.json()) as string[];
            if (controller.signal.aborted) return;

            setActors(names);
            setStatusMessage('');
        } catch {
            if (!controller.signal.aborted) {
                setStatusMessage(`Could not load ${noun}s. Reopen to retry.`);
            }
        } finally {
            activeRequest.current = null;
        }
    };

    const names = value && !actors.includes(value) ? [...actors, value] : actors;
    return (
        <SearchablePicker
            noun={noun}
            triggerLabel={label}
            value={value}
            items={[
                { value: '', label: `All ${noun}s` },
                ...names.map((name) => ({ value: name, label: name }))
            ]}
            statusMessage={statusMessage}
            onOpen={() => void loadActors()}
            onChange={onChange}
        />
    );
}
