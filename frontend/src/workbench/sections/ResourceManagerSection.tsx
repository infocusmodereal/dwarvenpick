import { useEffect, useMemo, useState } from 'react';
import InlineNotice from '../components/InlineNotice';
import { HistoryTimestamp } from '../components/HistoryTableControls';
import { IconButton, InfoHint, LabeledActionButton } from '../components/WorkbenchIcons';
import ScriptLibrary, { type ScriptLibraryProps } from './ScriptLibrary';
import type {
    ResourceFormState,
    ResourceManagerMode,
    ResourceScope,
    ResourceVersionAction,
    ResourceVersionResponse
} from '../types';

type ResourceManagerSectionProps = ScriptLibraryProps & {
    resourceEditorMode: ResourceManagerMode;
    resourceFormState: ResourceFormState;
    onResourceFormChange: (next: ResourceFormState) => void;
    savingResource: boolean;
    resourceVersions: ResourceVersionResponse[];
    loadingResourceVersions: boolean;
    restoringResourceVersionId: string;
    onRefreshVersions: () => void;
    onRestoreResourceVersion: (versionId: string) => void;
    onSaveResource: () => void;
    onCancelEdit: () => void;
};

const resourceTitleHelpText =
    'Start with a letter or number. Then use letters, numbers, dots or hyphens.';
const resourceFolderHelpText =
    "Use '/' to separate folders. Each folder name must start with a letter or number and may include dots or hyphens.";
const resourceTagHelpText =
    'Use lowercase letters, numbers, dots or hyphens. Press comma or Enter to turn a tag into a chip.';
const resourceTagPattern = /^[a-z0-9][a-z0-9.-]*$/;

const parseTagEditorState = (
    value: string
): {
    committedTags: string[];
    draft: string;
} => {
    const segments = value.split(',');
    const trailingSeparator = /,\s*$/.test(value);
    const committedTags =
        segments.length > 1
            ? segments
                  .slice(0, -1)
                  .map((segment) => segment.trim().toLowerCase())
                  .filter(
                      (segment, index, allSegments) =>
                          segment.length > 0 && allSegments.indexOf(segment) === index
                  )
            : [];
    const draft = trailingSeparator ? '' : (segments.at(-1) ?? '').trimStart().toLowerCase();
    return {
        committedTags,
        draft
    };
};

const composeTagInput = (committedTags: string[], draft: string): string => {
    const normalizedTags = committedTags.filter(
        (tag, index) => tag.length > 0 && committedTags.indexOf(tag) === index
    );
    const normalizedDraft = draft.trimStart().toLowerCase();

    if (!normalizedDraft) {
        return normalizedTags.length > 0 ? `${normalizedTags.join(', ')}, ` : '';
    }

    return normalizedTags.length > 0
        ? `${normalizedTags.join(', ')}, ${normalizedDraft}`
        : normalizedDraft;
};

const formatVersionActionLabel = (action: ResourceVersionAction): string => {
    switch (action) {
        case 'CREATED':
            return 'Created';
        case 'UPDATED_METADATA':
            return 'Metadata update';
        case 'UPDATED_CONTENT':
            return 'Content update';
        case 'RESTORED':
            return 'Restored';
        case 'DUPLICATED':
            return 'Duplicated';
        default:
            return action;
    }
};

export default function ResourceManagerSection({
    hidden,
    resourceError,
    resourceEditorMode,
    resourceFormState,
    onResourceFormChange,
    savingResource,
    resourceVersions,
    loadingResourceVersions,
    restoringResourceVersionId,
    onRefreshVersions,
    onRestoreResourceVersion,
    onSaveResource,
    onCancelEdit,
    ...libraryProps
}: ResourceManagerSectionProps) {
    const { resourceDatasourceOptions, resourceGroupOptions } = libraryProps;
    const [tagEditorError, setTagEditorError] = useState('');
    const { committedTags, draft: tagDraft } = useMemo(
        () => parseTagEditorState(resourceFormState.tagsInput),
        [resourceFormState.tagsInput]
    );

    useEffect(() => {
        setTagEditorError('');
    }, [
        resourceEditorMode,
        resourceFormState.folderPath,
        resourceFormState.scope,
        resourceFormState.tagsInput,
        resourceFormState.title
    ]);

    const updateTagsInput = (nextCommittedTags: string[], nextDraft: string) => {
        onResourceFormChange({
            ...resourceFormState,
            tagsInput: composeTagInput(nextCommittedTags, nextDraft)
        });
    };

    const commitTagDraft = () => {
        const normalizedDraft = tagDraft.trim().toLowerCase();
        if (!normalizedDraft) {
            setTagEditorError('');
            updateTagsInput(committedTags, '');
            return;
        }

        if (!resourceTagPattern.test(normalizedDraft)) {
            setTagEditorError(
                'Tags must start with a letter or number and only use lowercase letters, numbers, dots or hyphens.'
            );
            return;
        }

        setTagEditorError('');
        updateTagsInput([...committedTags, normalizedDraft], '');
    };

    const isList = resourceEditorMode === 'list';
    return (
        <>
            <ScriptLibrary
                {...libraryProps}
                hidden={hidden || !isList}
                resourceError={resourceError}
            />
            {!isList && (
                <section
                    className="panel history-panel script-editor-panel"
                    hidden={hidden}
                    aria-label="Script editor"
                >
                    <header className="inspection-heading">
                        <h2>{resourceEditorMode === 'create' ? 'New script' : 'Edit script'}</h2>
                        <button type="button" className="history-clear" onClick={onCancelEdit}>
                            Back to scripts
                        </button>
                    </header>
                    {resourceError && <InlineNotice tone="error">{resourceError}</InlineNotice>}
                    <div className="resource-manager-form stack-form">
                        <div className="resource-manager-form-grid">
                            <div className="filter-field resource-form-field">
                                <label htmlFor="resource-form-title" className="label-with-help">
                                    <span>Title</span>
                                    <InfoHint text={resourceTitleHelpText} />
                                </label>
                                <input
                                    id="resource-form-title"
                                    value={resourceFormState.title}
                                    onChange={(event) =>
                                        onResourceFormChange({
                                            ...resourceFormState,
                                            title: event.target.value
                                        })
                                    }
                                    placeholder="consumer-lag-triage"
                                />
                            </div>

                            <div className="filter-field resource-form-field">
                                <label htmlFor="resource-form-space">Space</label>
                                <div className="select-wrap">
                                    <select
                                        id="resource-form-space"
                                        value={resourceFormState.scope}
                                        onChange={(event) =>
                                            onResourceFormChange({
                                                ...resourceFormState,
                                                scope: event.target.value as ResourceScope
                                            })
                                        }
                                    >
                                        <option value="PRIVATE">Private</option>
                                        <option value="SHARED">Shared</option>
                                    </select>
                                </div>
                            </div>

                            <div className="filter-field resource-form-field">
                                <label htmlFor="resource-form-group">Group</label>
                                <div className="select-wrap">
                                    <select
                                        id="resource-form-group"
                                        value={resourceFormState.groupId}
                                        onChange={(event) =>
                                            onResourceFormChange({
                                                ...resourceFormState,
                                                groupId: event.target.value
                                            })
                                        }
                                        disabled={resourceFormState.scope !== 'SHARED'}
                                    >
                                        <option value="">
                                            {resourceFormState.scope === 'SHARED'
                                                ? 'Choose a group'
                                                : 'Not required'}
                                        </option>
                                        {resourceGroupOptions.map((groupId) => (
                                            <option
                                                key={`resource-form-group-${groupId}`}
                                                value={groupId}
                                            >
                                                {groupId}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            <div className="filter-field resource-form-field">
                                <label htmlFor="resource-form-folder" className="label-with-help">
                                    <span>Folder</span>
                                    <InfoHint text={resourceFolderHelpText} />
                                </label>
                                <input
                                    id="resource-form-folder"
                                    value={resourceFormState.folderPath}
                                    onChange={(event) =>
                                        onResourceFormChange({
                                            ...resourceFormState,
                                            folderPath: event.target.value
                                        })
                                    }
                                    placeholder="oncall/kafka"
                                />
                            </div>

                            <div className="filter-field resource-form-field">
                                <label htmlFor="resource-form-datasource">Connection</label>
                                <div className="select-wrap">
                                    <select
                                        id="resource-form-datasource"
                                        value={resourceFormState.datasourceId}
                                        onChange={(event) =>
                                            onResourceFormChange({
                                                ...resourceFormState,
                                                datasourceId: event.target.value
                                            })
                                        }
                                    >
                                        <option value="">No fixed connection</option>
                                        {resourceDatasourceOptions.map((datasource) => (
                                            <option
                                                key={`resource-form-ds-${datasource.id}`}
                                                value={datasource.id}
                                            >
                                                {datasource.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            <div className="filter-field resource-form-field">
                                <label htmlFor="resource-form-tags" className="label-with-help">
                                    <span>Tags</span>
                                    <InfoHint text={resourceTagHelpText} />
                                </label>
                                <div className="resource-tag-editor">
                                    {committedTags.map((tag) => (
                                        <span
                                            key={`resource-tag-chip-${tag}`}
                                            className="status-pill"
                                        >
                                            <span>{tag}</span>
                                            <button
                                                type="button"
                                                className="resource-tag-chip-remove"
                                                onClick={() => {
                                                    setTagEditorError('');
                                                    updateTagsInput(
                                                        committedTags.filter(
                                                            (entry) => entry !== tag
                                                        ),
                                                        tagDraft
                                                    );
                                                }}
                                                aria-label={`Remove tag ${tag}`}
                                            >
                                                x
                                            </button>
                                        </span>
                                    ))}
                                    <input
                                        id="resource-form-tags"
                                        value={tagDraft}
                                        onChange={(event) => {
                                            setTagEditorError('');
                                            updateTagsInput(committedTags, event.target.value);
                                        }}
                                        onBlur={commitTagDraft}
                                        onKeyDown={(event) => {
                                            if (event.key === ',' || event.key === 'Enter') {
                                                event.preventDefault();
                                                commitTagDraft();
                                                return;
                                            }
                                            if (
                                                event.key === 'Backspace' &&
                                                !tagDraft &&
                                                committedTags.length > 0
                                            ) {
                                                event.preventDefault();
                                                setTagEditorError('');
                                                updateTagsInput(committedTags.slice(0, -1), '');
                                            }
                                        }}
                                        placeholder={
                                            committedTags.length === 0
                                                ? 'oncall, kafka, lag'
                                                : 'Add another tag'
                                        }
                                    />
                                </div>
                                {tagEditorError ? (
                                    <InlineNotice tone="error" className="resource-tag-error">
                                        {tagEditorError}
                                    </InlineNotice>
                                ) : null}
                            </div>
                        </div>

                        <label className="checkbox-inline resource-form-checkbox">
                            <input
                                type="checkbox"
                                checked={resourceFormState.allowGroupEdit}
                                onChange={(event) =>
                                    onResourceFormChange({
                                        ...resourceFormState,
                                        allowGroupEdit: event.target.checked
                                    })
                                }
                                disabled={resourceFormState.scope !== 'SHARED'}
                            />
                            <span>Allow group members to edit content</span>
                        </label>

                        <div className="stack-form">
                            <label htmlFor="resource-form-sql">SQL</label>
                            <textarea
                                id="resource-form-sql"
                                className="resource-sql-textarea"
                                value={resourceFormState.sql}
                                onChange={(event) =>
                                    onResourceFormChange({
                                        ...resourceFormState,
                                        sql: event.target.value
                                    })
                                }
                                placeholder="SELECT 1;"
                            />
                        </div>

                        <div className="history-detail-actions">
                            <LabeledActionButton
                                icon="save"
                                label={
                                    savingResource
                                        ? 'Saving…'
                                        : resourceEditorMode === 'create'
                                          ? 'Create script'
                                          : 'Save changes'
                                }
                                title="Save script"
                                onClick={onSaveResource}
                                disabled={savingResource}
                                variant="primary"
                            />
                            <button type="button" className="history-clear" onClick={onCancelEdit}>
                                Cancel
                            </button>
                        </div>
                    </div>
                    {resourceEditorMode === 'edit' && (
                        <details className="resource-history-panel">
                            <summary>Version history</summary>
                            <div className="resource-history-content stack-form">
                                <div className="history-detail-actions">
                                    <IconButton
                                        icon="refresh"
                                        title="Refresh version history"
                                        onClick={onRefreshVersions}
                                        disabled={loadingResourceVersions}
                                    />
                                </div>
                                <div className="history-table-wrap">
                                    <table className="result-table history-table history-inspection-table">
                                        <thead>
                                            <tr>
                                                <th>Revision</th>
                                                <th>Saved</th>
                                                <th>Actor</th>
                                                <th>Action</th>
                                                <th>Preview</th>
                                                <th>Actions</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {resourceVersions.length === 0 ? (
                                                <tr>
                                                    <td colSpan={6}>
                                                        {loadingResourceVersions
                                                            ? 'Loading version history...'
                                                            : 'No saved revisions yet.'}
                                                    </td>
                                                </tr>
                                            ) : (
                                                resourceVersions.map((version) => (
                                                    <tr
                                                        key={`resource-version-${version.versionId}`}
                                                    >
                                                        <td>r{version.revision}</td>
                                                        <td>
                                                            <HistoryTimestamp
                                                                value={version.savedAt}
                                                            />
                                                        </td>
                                                        <td>{version.savedBy}</td>
                                                        <td>
                                                            <span className="status-pill">
                                                                {formatVersionActionLabel(
                                                                    version.action
                                                                )}
                                                            </span>
                                                        </td>
                                                        <td>
                                                            <div className="resource-title-cell">
                                                                <strong>{version.title}</strong>
                                                                <span className="resource-sql-preview">
                                                                    {version.sql || 'Empty script'}
                                                                </span>
                                                            </div>
                                                        </td>
                                                        <td className="history-actions">
                                                            <button
                                                                type="button"
                                                                className="chip"
                                                                onClick={() =>
                                                                    onRestoreResourceVersion(
                                                                        version.versionId
                                                                    )
                                                                }
                                                                disabled={
                                                                    loadingResourceVersions ||
                                                                    restoringResourceVersionId ===
                                                                        version.versionId
                                                                }
                                                            >
                                                                {restoringResourceVersionId ===
                                                                version.versionId
                                                                    ? 'Restoring...'
                                                                    : 'Restore'}
                                                            </button>
                                                        </td>
                                                    </tr>
                                                ))
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </details>
                    )}
                </section>
            )}
        </>
    );
}
