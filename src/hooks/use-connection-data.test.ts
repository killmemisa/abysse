import { describe, expect, it } from 'vitest'

import { mergeConnectionSnapshot } from './use-connection-data'

const conn = (id: string, upload: number, download: number) =>
  ({
    id,
    metadata: {},
    upload,
    download,
    start: '',
    chains: [],
    rule: '',
    rulePayload: '',
  }) as unknown as IConnectionsItem

const snap = (...connections: IConnectionsItem[]) =>
  ({
    uploadTotal: 0,
    downloadTotal: 0,
    connections,
  }) as unknown as IConnections

describe('mergeConnectionSnapshot speed', () => {
  it('uses byte deltas for a continuous stream', () => {
    const a = mergeConnectionSnapshot(snap(conn('a', 100, 1000)))
    const b = mergeConnectionSnapshot(snap(conn('a', 150, 1600)), a)
    expect(b.activeConnections[0].curUpload).toBe(50)
    expect(b.activeConnections[0].curDownload).toBe(600)
  })

  it('does not report traffic accumulated during a pause as speed', () => {
    const a = mergeConnectionSnapshot(snap(conn('a', 100, 1000)))
    const b = mergeConnectionSnapshot(
      snap(conn('a', 9_000_100, 90_001_000)),
      a,
      true,
    )
    expect(b.activeConnections[0].curUpload).toBe(0)
    expect(b.activeConnections[0].curDownload).toBe(0)
    expect(b.activeConnections[0].download).toBe(90_001_000)
  })

  it('still tracks new and closed connections after a pause', () => {
    const a = mergeConnectionSnapshot(
      snap(conn('a', 1, 1), conn('gone', 5, 5)),
    )
    const b = mergeConnectionSnapshot(
      snap(conn('a', 2, 2), conn('new', 7, 7)),
      a,
      true,
    )
    expect(b.closedConnections.map((c) => c.id)).toEqual(['gone'])
    expect(b.activeConnections.map((c) => c.id)).toEqual(['a', 'new'])
    expect(b.activeConnections[1].curDownload).toBe(0)
  })
})
