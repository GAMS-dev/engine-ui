import { fuzzyScore } from '../util/fuzzyMatch';

describe('fuzzyScore', () => {
  it('matches an exact substring', () => {
    expect(fuzzyScore('main', 'main.gms')).not.toBeNull();
  });

  it('matches non-contiguous characters in order', () => {
    expect(fuzzyScore('mfe', 'modelFileEditor.jsx')).not.toBeNull();
  });

  it('is case-insensitive', () => {
    expect(fuzzyScore('MAIN', 'main.gms')).not.toBeNull();
    expect(fuzzyScore('main', 'MAIN.GMS')).not.toBeNull();
  });

  it('returns null when a character is missing entirely', () => {
    expect(fuzzyScore('xyz', 'main.gms')).toBeNull();
  });

  it('returns null when characters appear out of order', () => {
    expect(fuzzyScore('tsg', 'gst.gms')).toBeNull();
  });

  it('returns 0 (a match, not null) for an empty query', () => {
    expect(fuzzyScore('', 'main.gms')).toBe(0);
  });

  it('scores a prefix match higher than a scattered match', () => {
    const prefixScore = fuzzyScore('main', 'main.gms');
    const scatteredScore = fuzzyScore('main', 'my-archive-info.n');
    expect(prefixScore).toBeGreaterThan(scatteredScore);
  });

  it('scores a contiguous run higher than the same letters split apart', () => {
    const contiguous = fuzzyScore('abc', 'xabcx');
    const split = fuzzyScore('abc', 'xaxbxcx');
    expect(contiguous).toBeGreaterThan(split);
  });

  it('scores a match right after a path/word separator higher than mid-word', () => {
    const afterSeparator = fuzzyScore('lst', 'main.lst');
    const midWord = fuzzyScore('lst', 'mainlst.gms');
    expect(afterSeparator).toBeGreaterThan(midWord);
  });
});
