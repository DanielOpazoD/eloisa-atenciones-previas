/**
 * Minimal CSS reader shared by the static style guards (zero dependencies, no browser).
 */

/** Flat list of `{ selector, body }` style rules (unwraps @media / @supports, skips @keyframes). */
export function parseCssRules(css) {
  const rules = [];
  const walk = (text) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open === -1) break;
      const prelude = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "{") depth += 1;
        else if (text[j] === "}") depth -= 1;
        j += 1;
      }
      const body = text.slice(open + 1, j - 1);
      if (/^@(media|supports)/.test(prelude)) walk(body);
      else if (!prelude.startsWith("@")) rules.push({ selector: prelude.replace(/\s+/g, " "), body });
      i = j;
    }
  };
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ""));
  return rules;
}

/** Value of `prop` inside a rule body, or `undefined` when the rule does not declare it. */
export const declaration = (body, prop) =>
  (body.match(new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+);`)) || [])[1]?.trim();
