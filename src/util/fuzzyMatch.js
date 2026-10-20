// Subsequence match ("mfe" matches "modelFileEditor.jsx"). Returns a score
// (higher is better; consecutive and post-separator hits weigh more) or null
// when `query` doesn't match.
const SEPARATORS = new Set(['/', '.', '-', '_', ' ']);

function fuzzyScore(query, text) {
  if (!query) {
    return 0;
  }
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] !== q[qi]) {
      consecutive = 0;
      continue;
    }
    consecutive += 1;
    score += 1 + consecutive;
    if (ti === 0 || SEPARATORS.has(t[ti - 1])) {
      score += 5;
    }
    qi += 1;
  }
  return qi === q.length ? score : null;
}

export { fuzzyScore };
