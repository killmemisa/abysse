import { Suspense, lazy } from 'react'

import { loadMonacoEditor } from '@/services/monaco'

type MonacoEditorProps = import('@monaco-editor/react').EditorProps

let monacoEditorBundle: Awaited<ReturnType<typeof loadMonacoEditor>>

const MonacoEditorView = ({
  beforeMount,
  theme,
  options,
  ...props
}: MonacoEditorProps) => {
  const { Editor, beforeEditorMount } = monacoEditorBundle

  return (
    <Editor
      {...props}
      theme={theme === 'vs-dark' ? 'abysse-dark' : theme}
      options={{
        ...options,
        fontSize: options?.fontSize ?? 12,
        padding: { top: 14, bottom: 14, ...options?.padding },
        scrollbar: {
          ...options?.scrollbar,
          verticalScrollbarSize: 4,
          horizontalScrollbarSize: 4,
          useShadows: false,
        },
      }}
      beforeMount={(monaco) => {
        beforeEditorMount()
        monaco.editor.defineTheme('abysse-dark', {
          base: 'vs-dark',
          inherit: true,
          rules: [],
          colors: {
            'editor.background': '#100c18',
            'editor.foreground': '#e6dced',
            'editorLineNumber.foreground': '#665775',
            'editorLineNumber.activeForeground': '#c58aff',
            'editor.lineHighlightBackground': '#c58aff08',
            'editor.selectionBackground': '#9763c53b',
            'editorCursor.foreground': '#c58aff',
            'editorWidget.background': '#1b1426',
            'editorWidget.border': '#3f2c52',
            'editorSuggestWidget.background': '#1b1426',
          },
        })
        beforeMount?.(monaco)
      }}
    />
  )
}

const MonacoEditorContent = lazy(async () => {
  monacoEditorBundle = await loadMonacoEditor()
  return { default: MonacoEditorView }
})

export const MonacoEditor = (props: MonacoEditorProps) => (
  <Suspense fallback={null}>
    <MonacoEditorContent {...props} />
  </Suspense>
)
