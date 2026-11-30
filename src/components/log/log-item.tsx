import type { ReactNode } from 'react'

import type { SearchState } from '@/components/base'

interface Props {
  value: ILogItem
  searchState?: SearchState
}

const levelOf = (type: string) =>
  type.includes('err')
    ? 'error'
    : type.includes('warn')
      ? 'warn'
      : type.includes('debug')
        ? 'debug'
        : 'info'

const LogItem = ({ value, searchState }: Props) => {
  const renderHighlightText = (text: string) => {
    if (!searchState?.text.trim()) return text

    try {
      const searchText = searchState.text
      let pattern: string

      if (searchState.useRegularExpression) {
        try {
          new RegExp(searchText)
          pattern = searchText
        } catch {
          pattern = searchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        }
      } else {
        const escaped = searchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        pattern = searchState.matchWholeWord ? `\\b${escaped}\\b` : escaped
      }

      const flags = searchState.matchCase ? 'g' : 'gi'
      const regex = new RegExp(pattern, flags)
      const elements: ReactNode[] = []
      let lastIndex = 0
      let match: RegExpExecArray | null

      while ((match = regex.exec(text)) !== null) {
        const start = match.index
        const matchText = match[0]

        if (matchText === '') {
          regex.lastIndex += 1
          continue
        }

        if (start > lastIndex) {
          elements.push(text.slice(lastIndex, start))
        }

        elements.push(<mark key={`highlight-${start}`}>{matchText}</mark>)

        lastIndex = start + matchText.length
      }

      if (lastIndex < text.length) {
        elements.push(text.slice(lastIndex))
      }

      return elements.length ? elements : text
    } catch {
      return text
    }
  }

  const level = levelOf(value.type.toLowerCase())
  return (
    <div className={`line lvl-${level}`}>
      <span className="l-time">{renderHighlightText(value.time || '')}</span>
      <span className="l-lvl">{level.toUpperCase()}</span>
      <span className="l-msg">{renderHighlightText(value.payload)}</span>
    </div>
  )
}

export default LogItem
