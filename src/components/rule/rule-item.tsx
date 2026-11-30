import { memo } from 'react'

interface Props {
  lineNo: number
  type: string
  payload: string
  target: string
  /** The target as the interface names it (DIRECT reads as the word for direct). */
  targetLabel: string
  restLabel: string
}

/** One rule: its place in the order, type, value and where the traffic goes. */
const RuleItem = memo(function RuleItem({
  lineNo,
  type,
  payload,
  target,
  targetLabel,
  restLabel,
}: Props) {
  const reject = target === 'REJECT' || target === 'REJECT-DROP'
  return (
    <div className="rule-item" role="row">
      <span className="rule-n" role="cell">
        {lineNo}
      </span>
      <span className="rule-type" role="cell" title={type}>
        {type}
      </span>
      <span
        className={`rule-pay${payload ? '' : ' is-rest'}`}
        role="cell"
        title={payload || undefined}
      >
        {payload || restLabel}
      </span>
      <span
        className={`chip${reject ? ' is-reject' : ''}`}
        role="cell"
        title={target}
      >
        {targetLabel}
      </span>
    </div>
  )
})

export default RuleItem
