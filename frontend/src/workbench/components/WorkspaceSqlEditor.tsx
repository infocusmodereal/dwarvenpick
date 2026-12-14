import Editor, { loader, type EditorProps } from '@monaco-editor/react';
import * as Monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController';
import 'monaco-editor/esm/vs/editor/contrib/snippet/browser/snippetController2';
import 'monaco-editor/esm/vs/basic-languages/sql/sql.contribution';
import { attachStatementPreview } from '../sqlEditorRunTarget';

loader.config({ monaco: Monaco });

export default function WorkspaceSqlEditor({ onMount, ...props }: EditorProps) {
    return (
        <Editor
            {...props}
            onMount={(editor, monaco) => {
                attachStatementPreview(editor);
                onMount?.(editor, monaco);
            }}
        />
    );
}
