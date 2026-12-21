import { describe, it, expect } from 'vitest';
import { encodeBasicTemplate, takeBasicAuthNode } from '../basicAuthTemplate';

const withHeader = (value: string) => {
  const request = { method: 'GET', url: 'https://a.test', headers: [{ key: 'Authorization', value }, { key: 'X', value: '1' }] };
  return { id: '1', timestamp: 1, request, requestState: request } as any;
};

describe('takeBasicAuthNode', () => {
  it('turns a saved Basic template into an auth block, so an exported file resolves the names', () => {
    const { entry, authNode } = takeBasicAuthNode(withHeader(encodeBasicTemplate('{{USER}}', '{{PASS}}')));
    expect(entry.request.headers).toEqual([{ key: 'X', value: '1' }]);
    expect((entry as any).requestState.headers).toEqual([{ key: 'X', value: '1' }]);
    expect(authNode.attrs).toEqual({ authType: 'basic' });
    expect(JSON.stringify(authNode)).toContain('{{USER}}');
    expect(JSON.stringify(authNode)).toContain('{{PASS}}');
  });

  it('leaves other Authorization headers alone', () => {
    for (const value of [`Basic ${btoa('alice:typed')}`, 'Bearer {{TOKEN}}', 'Basic not-base64!']) {
      const original = withHeader(value);
      const { entry, authNode } = takeBasicAuthNode(original);
      expect(entry).toBe(original);
      expect(authNode).toBeUndefined();
    }
  });
});
