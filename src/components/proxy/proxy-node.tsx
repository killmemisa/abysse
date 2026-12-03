import { memo } from 'react'

import { cachedNodeLabel, useToolText } from '@/components/home/tool-format'
import { declaredCountry } from '@/components/orbita/countries'
import { Flag } from '@/components/orbita/flag'
import { Ping } from '@/components/orbita/home/home-view'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useProxyDelayState } from '@/hooks/use-proxy-delay-state'
import type { ProxyGroupView, ResolvedProxyMember } from '@/types/proxy-view'
import { classifyDelay } from '@/utils/delay'

/** What a click on a server does in its group. */
export type NodeAction = 'choose' | 'pin' | 'locked'

interface Props {
  group: ProxyGroupView
  member: ResolvedProxyMember
  selected: boolean
  pinned: boolean
  action: NodeAction
  onPick: (group: ProxyGroupView, member: ResolvedProxyMember) => void
}

/** A server of a group: choosing it and checking its latency are two buttons. */
export const ProxyNode = memo(function ProxyNode({
  group,
  member,
  selected,
  pinned,
  action,
  onPick,
}: Props) {
  const { t, route, language } = useToolText()
  // Each server listens to its own result, so a finished check redraws only it.
  const { delayValue, isPreset, timeout, onDelay } = useProxyDelayState(
    member,
    group.name,
  )
  const name = member.ref.name
  const unresolved = member.kind === 'unresolved'
  const locked = action === 'locked' || unresolved
  const code = member.kind === 'node' ? declaredCountry(name) : null
  const state = classifyDelay(delayValue, timeout)
  // A provider's node is not the running config's server of that name: no label of its own.
  const label =
    member.kind === 'node' && member.node.source.kind === 'provider'
      ? cachedNodeLabel(name, language)
      : route(name)
  const hint = locked
    ? t('tools.groups.locked')
    : action === 'pin'
      ? pinned
        ? t('tools.groups.unpin')
        : t('tools.groups.pin')
      : t('tools.groups.choose')

  return (
    <div
      className={`node${selected ? ' is-on' : ''}${locked ? ' is-locked' : ''}`}
    >
      <button
        type="button"
        className="node-pick"
        aria-pressed={selected}
        disabled={locked}
        title={name === label ? hint : `${name}\n${hint}`}
        onClick={() => onPick(group, member)}
      >
        {code ? (
          <Flag code={code} />
        ) : (
          <span className="flag flag-none">
            <OrbitaIcon name={member.kind === 'group' ? 'grid' : 'globe'} />
          </span>
        )}
        <span className="node-name">{label}</span>
        {pinned && (
          <span className="chip chip-accent node-chip">
            {t('tools.groups.pinned')}
          </span>
        )}
      </button>
      {!isPreset && (
        <button
          type="button"
          className="node-ping"
          title={state === 'untested' ? t('home.abysse.noMeasurement') : undefined}
          aria-label={`${t('tools.groups.testNode')}: ${label}`}
          disabled={state === 'testing'}
          onClick={() => void onDelay()}
        >
          {state === 'testing' ? (
            <span
              className="spinner is-ping"
              role="status"
              aria-label={t('home.abysse.testing')}
            />
          ) : state === 'measured' ? (
            <Ping delay={delayValue} unit={t('home.abysse.ms')} />
          ) : state === 'untested' ? (
            <span className="ping is-idle">
              <b>—</b>
            </span>
          ) : (
            <span className="ping is-fail">
              <b>{t('shared.labels.timeout')}</b>
            </span>
          )}
        </button>
      )}
    </div>
  )
})
