import { describe, expect, it } from 'vitest';
import { chunkNote } from './chunking';
import { parseWikiLinks, renameWikiLinks } from './wikilinks';

describe('parseWikiLinks', () => {
  it('returns distinct targets, ignoring aliases and case', () => {
    const content = 'See [[Project X]], [[project x|the project]] and [[ Meeting  Notes ]]. Not [single] or [[]].';
    expect(parseWikiLinks(content)).toEqual(['Project X', 'Meeting Notes']);
  });
});

describe('renameWikiLinks', () => {
  it('rewrites plain and aliased links to the renamed note only', () => {
    const content = 'A [[Old Name]], B [[old name|alias]], C [[Old Name Two]], D [[Other]]';
    expect(renameWikiLinks(content, 'Old Name', 'New Name')).toBe(
      'A [[New Name]], B [[New Name|alias]], C [[Old Name Two]], D [[Other]]',
    );
  });

  it('leaves content without matching links unchanged', () => {
    const content = 'No links to [[Something Else]] here';
    expect(renameWikiLinks(content, 'Old', 'New')).toBe(content);
  });
});

describe('chunkNote', () => {
  it('prefixes every chunk with the note title', () => {
    const content = Array.from({ length: 2000 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkNote('My Note', content, 100, 20);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.startsWith('Title: My Note\n\n')).toBe(true);
  });

  it('overlaps consecutive chunks and covers the whole text', () => {
    const content = Array.from({ length: 500 }, (_, i) => `w${i}`).join(' ');
    const chunks = chunkNote('T', content, 50, 10).map((c) => c.replace('Title: T\n\n', ''));
    const firstWordOfSecond = chunks[1].split(' ')[0];
    expect(chunks[0]).toContain(firstWordOfSecond);
    expect(chunks[chunks.length - 1].endsWith('w499')).toBe(true);
  });

  it('produces a single title-only chunk for an empty note', () => {
    expect(chunkNote('Empty', '   ')).toEqual(['Title: Empty']);
  });
});
