import { describe, expect, it } from 'vitest';
import { routeKind } from '../src/net/transport.js';

describe('routeKind (BLG-1604)', () => {
  it('tells a Tailscale address from a LAN, loopback or public one', () => {
    expect(routeKind('100.127.227.126')).toBe('Tailscale');
    expect(routeKind('fd7a:115c:a1e0::1')).toBe('Tailscale');
    expect(routeKind('::ffff:100.64.0.1')).toBe('Tailscale');
    expect(routeKind('100.128.0.1')).toBe('internet');
    expect(routeKind('172.17.12.209')).toBe('LAN');
    expect(routeKind('192.168.1.4')).toBe('LAN');
    expect(routeKind('10.0.0.2')).toBe('LAN');
    expect(routeKind('fe80::1')).toBe('LAN');
    expect(routeKind('127.0.0.1')).toBe('this computer');
    expect(routeKind('93.45.3.243')).toBe('internet');
    expect(routeKind('2a01:4f8::1')).toBe('internet');
  });
});
