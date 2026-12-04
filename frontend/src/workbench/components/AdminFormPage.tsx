import type { FormEventHandler, ReactNode } from 'react';

type HeadingProps = {
    title: string;
    subtitle?: string;
    backLabel: string;
    onBack: () => void;
};

export function AdminFormHeading({ title, subtitle, backLabel, onBack }: HeadingProps) {
    return (
        <header className="inspection-heading">
            <div>
                <h2>{title}</h2>
                {subtitle && <p>{subtitle}</p>}
            </div>
            <button className="history-clear" type="button" onClick={onBack}>
                {backLabel}
            </button>
        </header>
    );
}

export default function AdminFormPage({
    title,
    backLabel,
    onBack,
    onSubmit,
    submitLabel,
    submitting = false,
    narrow = false,
    children
}: Omit<HeadingProps, 'subtitle'> & {
    onSubmit: FormEventHandler<HTMLFormElement>;
    submitLabel: string;
    submitting?: boolean;
    narrow?: boolean;
    children: ReactNode;
}) {
    return (
        <div className={`admin-form-page${narrow ? ' is-narrow' : ''}`}>
            <AdminFormHeading title={title} backLabel={backLabel} onBack={onBack} />
            <form className="admin-form" onSubmit={onSubmit}>
                {children}
                <footer className="admin-form-actions">
                    <button type="button" className="labeled-action-button" onClick={onBack}>
                        Cancel
                    </button>
                    <button
                        type="submit"
                        className="labeled-action-button primary"
                        disabled={submitting}
                    >
                        {submitLabel}
                    </button>
                </footer>
            </form>
        </div>
    );
}
