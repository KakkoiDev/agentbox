import {createHash} from 'node:crypto';

export function replaceLines(source, edit) {
  if (createHash('sha256').update(source).digest('hex') !== edit.sha256)
    throw Error('Source hash changed; line edit was NOT applied. Refresh current source before retrying.');
  const lines = source.split('\n');
  const {start_line: start, end_line: end, lines: replacement} = edit;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 ||
      start > lines.length + 1 || end < start - 1 || end > lines.length ||
      !Array.isArray(replacement) || replacement.length > 200 ||
      !replacement.every(line => typeof line === 'string' && !/[\r\n\0]/.test(line)) ||
      replacement.join('\n').length > 12000)
    throw Error('Invalid line edit: use inclusive 1-based lines; end=start-1 inserts; lines=[] deletes.');
  lines.splice(start - 1, end - start + 1, ...replacement);
  const result = lines.join('\n');
  if (result === source) throw Error('Line edit has no effect; unchanged files are not progress.');
  return result;
}

export function lineEditSchema(file) {
  const count = file.content.split('\n').length;
  return {type: 'object', additionalProperties: false, properties: {
    path: {type: 'string', enum: [file.path]}, sha256: {type: 'string', enum: [file.sha256]},
    start_line: {type: 'integer', minimum: 1, maximum: count + 1}, end_line: {type: 'integer', minimum: 0, maximum: count},
    lines: {type: 'array', maxItems: 200, items: {type: 'string'}},
  }, required: ['path', 'sha256', 'start_line', 'end_line', 'lines']};
}
