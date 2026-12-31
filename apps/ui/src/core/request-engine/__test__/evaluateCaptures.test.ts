import { describe, expect, it } from 'vitest';
import { evaluateCaptures } from '../runtimeVariables';

const capture = (body: unknown, value: string) =>
  evaluateCaptures([{ key: 'captured', value, enabled: true }], undefined, { body }).captured;

describe('evaluateCaptures with a JSON array', () => {
  it('does not throw when the array holds strings, numbers or null', () => {
    expect(capture(['a', 'b'], '{{$res.body.0}}')).toBeNull();
    expect(capture({ tags: [1, 2] }, '{{$res.body.tags.name}}')).toBeNull();
    expect(capture([null], '{{$res.body.name}}')).toBeNull();
  });

  it('still reads items by index and key/value arrays by key', () => {
    expect(capture({ tags: ['x', 'y'] }, '{{$res.body.tags[1]}}')).toBe('y');
    expect(capture([{ key: 'token', value: 'abc' }], '{{$res.body.token}}')).toBe('abc');
    expect(capture([{ id: 7 }], '{{$res.body.id}}')).toBe(7);
  });
});
