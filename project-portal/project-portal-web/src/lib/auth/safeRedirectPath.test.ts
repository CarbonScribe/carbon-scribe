import { describe, it, expect } from 'vitest';
import { safeRedirectPath } from './safeRedirectPath';

describe('safeRedirectPath (#906)', () => {
  it('falls back to / when next is null or missing', () => {
    expect(safeRedirectPath(null)).toBe('/');
    expect(safeRedirectPath(undefined)).toBe('/');
    expect(safeRedirectPath('')).toBe('/');
  });

  it('rejects absolute URLs', () => {
    expect(safeRedirectPath('https://evil.example')).toBe('/');
    expect(safeRedirectPath('http://evil.example/path')).toBe('/');
  });

  it('rejects protocol-relative URLs', () => {
    expect(safeRedirectPath('//evil.example')).toBe('/');
    expect(safeRedirectPath('//evil.example/path')).toBe('/');
  });

  it('rejects backslash tricks', () => {
    expect(safeRedirectPath('/\\evil.example')).toBe('/');
    expect(safeRedirectPath('/\\/evil.example')).toBe('/');
  });

  it('rejects encoded payloads that decode to unsafe targets', () => {
    expect(safeRedirectPath('%2F%2Fevil.example')).toBe('/');
    expect(safeRedirectPath('/%5Cevil.example')).toBe('/');
    expect(safeRedirectPath('%68ttps://evil.example')).toBe('/');
  });

  it('rejects javascript: and other scheme URLs, including when given a leading slash', () => {
    expect(safeRedirectPath('javascript:alert(1)')).toBe('/');
    expect(safeRedirectPath('/javascript:alert(1)')).toBe('/');
    expect(safeRedirectPath('/data:text/html,evil')).toBe('/');
  });

  it('rejects auth routes to avoid redirect loops', () => {
    expect(safeRedirectPath('/login')).toBe('/');
    expect(safeRedirectPath('/register')).toBe('/');
    expect(safeRedirectPath('/forgot-password')).toBe('/');
    expect(safeRedirectPath('/reset-password')).toBe('/');
    expect(safeRedirectPath('/login?next=/projects')).toBe('/');
  });

  it('accepts valid internal paths and preserves query string and hash', () => {
    expect(safeRedirectPath('/projects')).toBe('/projects');
    expect(safeRedirectPath('/projects/abc-123')).toBe('/projects/abc-123');
    expect(safeRedirectPath('/projects?tab=team')).toBe('/projects?tab=team');
    expect(safeRedirectPath('/projects/abc#comments')).toBe('/projects/abc#comments');
  });

  it('falls back to malformed percent-encoding safely', () => {
    expect(safeRedirectPath('/%')).toBe('/');
  });
});
