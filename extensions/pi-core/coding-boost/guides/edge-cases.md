---
triggers: edge, edge case, edge cases, boundary, boundaries, interval, intervals, half open, inclusive, exclusive, empty, spec, specification, overlap, overlapping, range, ranges
---
Edge cases: test the degenerate inputs on purpose: empty input, a single item, zero length or zero threshold, a range
that covers everything, equal or touching boundaries, the largest and smallest values. Decide each from the spec's
words, not from your code; a checker you derive from your own implementation repeats its bugs.
