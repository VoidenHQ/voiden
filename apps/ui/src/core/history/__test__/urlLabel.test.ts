import { describe, expect, it } from 'vitest';
import { urlLabel } from '../urlLabel';

describe('urlLabel', () => {
  it('keeps variable names as written', () => {
    expect(urlLabel('https://{{HOST}}/users/{{ID}}?key={{KEY}}')).toBe('{{HOST}}/users/{{ID}}');
    expect(urlLabel('{{BASE_URL}}/users#top')).toBe('{{BASE_URL}}/users');
  });

  it('shows host and path of a plain URL, and other text unchanged', () => {
    expect(urlLabel('https://api.example.com/users?key=1')).toBe('api.example.com/users');
    expect(urlLabel('not a url')).toBe('not a url');
  });
});
