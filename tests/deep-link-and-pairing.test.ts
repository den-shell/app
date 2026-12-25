import { describe, expect, it } from 'bun:test'
import { parseDenPairUrl } from '../resources/den/platform-bridge'

describe('den://pair deep link parser', () => {
  it('parses valid den://pair URLs with host, port, name, and optional token', () => {
    expect(parseDenPairUrl('den://pair?host=100.64.1.8&port=7878&name=Mac%20Studio&token=secret123')).toEqual({
      host: '100.64.1.8',
      port: 7878,
      name: 'Mac Studio',
      token: 'secret123',
    })
    expect(parseDenPairUrl('den://pair?host=192.168.1.42')).toEqual({
      host: '192.168.1.42',
      port: 7878,
      name: '192.168.1.42',
      token: undefined,
    })
  })

  it('rejects non-den schemes and missing host parameters', () => {
    expect(parseDenPairUrl('https://evil.com/pair?host=1.2.3.4')).toBeNull()
    expect(parseDenPairUrl('den://pair?port=7878')).toBeNull()
    expect(parseDenPairUrl('')).toBeNull()
  })
})
