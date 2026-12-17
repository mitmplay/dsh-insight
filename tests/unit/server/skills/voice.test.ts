// 3.1-T - buildVoiceMap: sidecar scan, locale merge, malformed skip.
import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildVoiceMap } from '../../../../src/lib/server/skills/voice';

let dir: string | null = null;
afterEach(() => { if (dir) { rmSync(dir, { recursive: true, force: true }); dir = null; } });

function seeded(skills: Record<string, Record<string, object>>) {
  dir = mkdtempSync(join(tmpdir(), 'voice-map-'));
  for (const [id, locales] of Object.entries(skills)) {
    for (const [locale, entry] of Object.entries(locales)) {
      const d = join(dir, id, '.dsi-voice');
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, locale + '.json'), JSON.stringify(entry));
    }
  }
  return dir;
}

describe('buildVoiceMap', () => {
  it('merges per-locale sidecars per skill id', () => {
    const d = seeded({
      'shelf-one': {
        en: { name: 'one', description: 'english', whenToUse: '' },
        zh: { name: '壹', description: '中文', whenToUse: '时' }
      }
    });
    const map = buildVoiceMap(d);
    expect(map['shelf-one'].en.description).toBe('english');
    expect(map['shelf-one'].zh.name).toBe('壹');
  });

  it('skips malformed sidecars without dying (best-effort scan)', () => {
    const d = seeded({});
    mkdirSync(join(d, 'broken', '.dsi-voice'), { recursive: true });
    writeFileSync(join(d, 'broken', '.dsi-voice', 'en.json'), '{nope');
    const map = buildVoiceMap(d);
    expect(map['broken']).toBeUndefined();
  });

  it('missing skills dir yields an empty map', () => {
    const map = buildVoiceMap('/nonexistent-voice-dir');
    expect(map).toEqual({});
  });

  it('a skill WITHOUT a .dsi-voice dir is skipped entirely', () => {
    const d = seeded({ 'shelf-voice': { en: { name: 'v', description: 'voiced' } } });
    mkdirSync(join(d, 'shelf-silent'), { recursive: true });
    const map = buildVoiceMap(d);
    expect(map['shelf-silent']).toBeUndefined();
    expect(Object.keys(map)).toEqual(['shelf-voice']);
  });

  it('a missing whenToUse defaults to an empty string; an absent locale file is skipped', () => {
    const d = seeded({ 'shelf-min': { en: { name: 'm', description: 'minimal' } } });
    const map = buildVoiceMap(d);
    expect(map['shelf-min'].en).toEqual({ name: 'm', description: 'minimal', whenToUse: '' });
    expect(map['shelf-min'].zh).toBeUndefined();
  });

  it('a sidecar whose name/description are not strings is skipped (not fatal, not partial)', () => {
    const d = seeded({
      'shelf-bad': {
        en: { name: 42, description: 'numbered' },
        zh: { name: 'ok', description: 'fine' }
      }
    });
    const map = buildVoiceMap(d);
    expect(map['shelf-bad'].en).toBeUndefined();
    expect(map['shelf-bad'].zh.name).toBe('ok');
  });

  it('a non-object JSON sidecar (null / array) is skipped', () => {
    const d = seeded({});
    mkdirSync(join(d, 'shelf-null', '.dsi-voice'), { recursive: true });
    writeFileSync(join(d, 'shelf-null', '.dsi-voice', 'en.json'), 'null');
    writeFileSync(join(d, 'shelf-null', '.dsi-voice', 'id.json'), '[]');
    const map = buildVoiceMap(d);
    expect(map['shelf-null']).toBeUndefined();
  });
});
