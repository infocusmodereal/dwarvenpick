import { useEffect, useRef, useState } from 'react';
import SearchablePicker from './SearchablePicker';

type Props = {
    value: string;
    onChange: (value: string) => void;
};

export default function HistoryActorPicker({ value, onChange }: Props) {
    const [actors, setActors] = useState<string[]>([]);
    const [statusMessage, setStatusMessage] = useState('');
    const activeRequest = useRef<AbortController | null>(null);

    useEffect(() => () => activeRequest.current?.abort(), []);

    const loadActors = async () => {
        if (activeRequest.current) return;

        const controller = new AbortController();
        activeRequest.current = controller;
        setStatusMessage('Loading users…');
        try {
            const response = await fetch('/api/queries/history/actors', {
                credentials: 'include',
                signal: controller.signal
            });
            if (!response.ok) throw new Error('Failed to load history users');
            const usernames = (await response.json()) as string[];
            if (controller.signal.aborted) return;

            setActors(usernames);
            setStatusMessage('');
        } catch {
            if (!controller.signal.aborted) {
                setStatusMessage('Could not load users. Reopen to retry.');
            }
        } finally {
            activeRequest.current = null;
        }
    };

    const usernames = value && !actors.includes(value) ? [...actors, value] : actors;
    return (
        <SearchablePicker
            noun="user"
            triggerLabel="Filter by username"
            value={value}
            items={[
                { value: '', label: 'All users' },
                ...usernames.map((username) => ({ value: username, label: username }))
            ]}
            statusMessage={statusMessage}
            onOpen={() => void loadActors()}
            onChange={onChange}
        />
    );
}
